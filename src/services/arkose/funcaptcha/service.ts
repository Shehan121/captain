// The Arkose (FunCaptcha) service: one captcha, one folder, one contract.
//
// The service owns the whole solve: it starts the local widget proxy, opens
// the widget page through the proxy, runs the solve loop, and returns the
// token. It writes no record and prints nothing: the CLI and the API own those.
//
// Limits:
//   - the token is returned in the outcome and nowhere else; the detail
//     carries only the token's length and hash prefix
//   - the enforcement script generates the bda telemetry in the real browser;
//     it is not spoofed or replayed
//   - Arkose's challenge types change over time; the solver handles rotation
//     and selection as of 2026-12

import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type {
  Service,
  ServiceEnv,
  ServiceOutcome,
  OutcomeStatus,
  Reason,
} from '../../../core/contract.js';
import { AppError } from '../../../core/errors.js';
import { isHostname, proxyAttempts, startWidgetProxy, type WidgetProxy } from '../../../core/proxy.js';
import { tokenMeta } from '../../../core/records.js';
import { widgetPageHtml, openWidgetPage, type WidgetPage } from './page.js';
import { solveChallenge, type SolveResult } from './solve.js';

const arkoseInputSchema = z
  .object({
    publicKey: z.string().min(1, 'publicKey is required'),
    domain: z.string().trim().toLowerCase().optional(),
    url: z.url({ protocol: /^https?$/ }).optional(),
    apiUrl: z.string().optional(),
    // The data-exchange blob captured from the real session (see capture.ts).
    // Strongly recommended: without it Arkose denies the fresh challenge.
    blob: z.string().optional(),
    language: z.string().optional(),
    maxRounds: z.number().int().min(1).max(20).optional(),
    proxy: z.url().optional(),
    userAgent: z.string().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const fromUrl = value.url ? new URL(value.url).hostname.toLowerCase() : undefined;
    if (value.domain === undefined && fromUrl === undefined) {
      ctx.addIssue({ code: 'custom', path: ['domain'], message: 'domain or url is required' });
    }
    if (value.domain !== undefined && fromUrl !== undefined && value.domain !== fromUrl) {
      ctx.addIssue({ code: 'custom', path: ['url'], message: 'url does not match domain' });
    }
    const domain = value.domain ?? fromUrl;
    if (domain !== undefined && !isHostname(domain)) {
      ctx.addIssue({ code: 'custom', path: ['domain'], message: 'domain is not a valid hostname' });
    }
  })
  .transform(({ url, domain, ...rest }) => ({
    ...rest,
    domain: (domain ?? new URL(url as string).hostname.toLowerCase()) as string,
  }));

export type ArkoseInput = z.infer<typeof arkoseInputSchema>;

function shortMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.length > 200 ? message.slice(0, 200) + '...' : message;
}

export const arkoseService: Service<ArkoseInput> = {
  id: 'arkose-funcaptcha',
  kind: 'solve',
  requires: { browser: true, model: true },
  input: arkoseInputSchema,

  async run(input: ArkoseInput, env: ServiceEnv): Promise<ServiceOutcome> {
    if (env.signal.aborted) throw new AppError('cancelled', 'the arkose run was cancelled');
    env.progress.phase('solving');

    const detail: Record<string, unknown> = {
      domain: input.domain,
      publicKey: input.publicKey,
      hasBlob: Boolean(input.blob),
      rounds: [],
      teardown: null,
    };

    let proxy: WidgetProxy | null = null;
    let widget: WidgetPage | null = null;
    let solved: SolveResult;

    const screenshotsDir = env.config.solveScreenshotsDir
      ? path.join(
          env.config.solveScreenshotsDir,
          new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomBytes(4).toString('hex'),
        )
      : undefined;
    if (screenshotsDir) mkdirSync(screenshotsDir, { recursive: true });

    try {
      const attempts = proxyAttempts(input.proxy, env.config.widgetRetries);
      let lastError: unknown;
      let used = 0;

      for (const upstream of attempts) {
        if (env.signal.aborted) throw new AppError('cancelled', 'the arkose run was cancelled');
        used += 1;

        try {
          proxy = await startWidgetProxy({
            targetHost: input.domain,
            page: widgetPageHtml({
              publicKey: input.publicKey,
              apiUrl: input.apiUrl,
              blob: input.blob,
              language: input.language,
            }),
            port: 0,
            certDir: env.config.widgetCertDir,
            upstreamProxy: upstream,
          });
        } catch (err) {
          throw new AppError('proxy_unreachable', 'widget proxy did not start: ' + shortMessage(err));
        }

        try {
          widget = await openWidgetPage({
            proxyServer: 'http://127.0.0.1:' + proxy.port,
            url: 'https://' + input.domain + '/',
            headless: env.config.headless,
            viewport: env.config.viewport,
            userAgent: input.userAgent,
            timeoutMs: env.config.widgetTimeoutMs,
          });
          break;
        } catch (err) {
          lastError = err;
          if (proxy) {
            await proxy.close();
            proxy = null;
          }
        }
      }

      detail.widgetAttempts = used;
      if (!widget) {
        throw new AppError(
          'widget_unavailable',
          'widget page did not load after ' + used + ' attempt(s): ' + shortMessage(lastError),
        );
      }

      solved = await solveChallenge({
        page: widget.page,
        maxRounds: input.maxRounds,
        screenshotsDir,
        signal: env.signal,
        progress: env.progress,
      });
    } finally {
      if (widget) await widget.close();
      if (proxy) await proxy.close();
    }

    detail.rounds = solved.rounds;
    if (solved.error) detail.error = solved.error;

    let token: string | null = solved.token ?? null;
    let status: OutcomeStatus;
    let reason: Reason | undefined;

    if (solved.outcome === 'token') {
      status = 'success';
    } else if (solved.outcome === 'blocked') {
      status = 'fail';
      reason = 'blocked';
    } else if (solved.outcome === 'rounds_exhausted') {
      status = 'fail';
      reason = 'rounds_exhausted';
    } else if (solved.outcome === 'cancelled') {
      status = 'error';
      reason = 'cancelled';
    } else {
      status = 'error';
      reason = 'internal';
    }

    detail.tokenMeta = tokenMeta(token);

    return {
      status,
      token,
      reason,
      usage: solved.usage,
      detail,
    };
  },
};
