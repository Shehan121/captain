// The GeeTest v4 widget page and the browser session that drives it.
//
// Part of the geetest-v4-slider service. Like the reCAPTCHA page, it is a minimal
// captain-owned page served by the local proxy under the target hostname, so a
// captcha id bound to that domain behaves as it does on the real site. The
// widget starts in "float" mode: a button the solver clicks, as a person would.
//
// Limits:
//   - every /load response is collected from the moment the page opens, so a
//     challenge loaded during navigation is never missed; GeeTest loads the
//     first challenge with the page, not on the click
//   - verdicts are read off the network (/verify), not from the page: patchright
//     evaluates in an isolated world that cannot see the widget's callbacks

import type { Page, Response } from 'patchright';
import { launchSession, type SessionCloseResult } from '../../../../core/browser.js';

/** What a GeeTest /load call returned for one challenge. */
export interface Challenge {
  captchaType: string;
  lotNumber: string;
  /** The rest of the answer, which differs per type. Image paths are on static.geetest.com. */
  data: Record<string, unknown>;
}

/** What a GeeTest /verify call returned for one drag. */
export interface Verdict {
  result: string;
  /** On success: lot_number, pass_token, gen_time, captcha_output (and captcha_id). */
  seccode: Record<string, unknown> | null;
}

export interface GeetestPage {
  page: Page;
  /** Resolves with the next /load the widget makes, in order. */
  nextChallenge(timeoutMs: number): Promise<Challenge>;
  /** Resolves with the next /verify verdict, in order. */
  nextVerdict(timeoutMs: number): Promise<Verdict>;
  close(): Promise<SessionCloseResult>;
}

/**
 * Without a risk type, GeeTest picks the puzzle. "float" shows GeeTest's own button. "bind" is opened by ours, the only
 * way for an invisible captcha id, and shows the puzzle in the middle of the window, where tall ones fit.
 */
export function geetestPageHtml(captchaId: string, riskType?: string, product: 'float' | 'bind' = 'float'): string {
  const config = JSON.stringify({ captchaId, product, riskType, language: 'eng' });
  const ready = product === 'float' ? "c.appendTo('#captcha');" : "c.onReady(function () { var b = document.getElementById('go'); b.onclick = function () { c.showCaptcha(); }; b.hidden = false; });";
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<title>captain widget page</title>',
    '<style>body{font-family:system-ui,sans-serif;margin:48px;color:#222}#captcha{margin-top:24px;width:300px}</style>',
    '<script src="https://static.geetest.com/v4/gt4.js"></script>',
    '</head>',
    '<body>',
    '<h1>captain local widget page</h1>',
    '<p>Served by the captain proxy under the target hostname.</p>',
    '<div id="captcha"></div>',
    '<button id="go" hidden style="font-size:16px;padding:12px 32px">Continue</button>',
    // The schema allows only hex ids and lowercase risk types, so the JSON
    // cannot close the script tag.
    "<script>initGeetest4(" + config + ", function (c) { " + ready + " });</script>",
    '</body>',
    '</html>'
  ].join('\n');
}

/** The data object of a JSONP body: callback({"data": {...}}). */
function jsonpData(body: string): Record<string, unknown> | null {
  const start = body.indexOf('(');
  const end = body.lastIndexOf(')');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(body.slice(start + 1, end)) as { data?: Record<string, unknown> };
    return parsed.data && typeof parsed.data === 'object' ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Parses a JSONP /verify body. */
export function parseVerify(body: string): Verdict | null {
  const d = jsonpData(body);
  if (!d || typeof d.result !== 'string') return null;
  const seccode = d.seccode && typeof d.seccode === 'object' ? (d.seccode as Record<string, unknown>) : null;
  return { result: d.result, seccode };
}

/** Parses a JSONP /load body: callback({...}). */
export function parseLoad(body: string): Challenge | null {
  const d = jsonpData(body);
  if (!d || typeof d.captcha_type !== 'string') return null;
  return { captchaType: d.captcha_type, lotNumber: String(d.lot_number ?? ''), data: d };
}

/** What opens the puzzle: GeeTest's button or, on a "bind" page, ours. */
export const START_BUTTON = '.geetest_btn_click, #go:not([hidden])';

export interface OpenGeetestOptions {
  targetHost: string;
  proxyPort: number;
  headless?: boolean;
  viewport?: { width: number; height: number };
  userAgent?: string;
  timeoutMs?: number;
}

/** Launches the browser through the local proxy and opens the widget page. */
export async function openGeetestPage(options: OpenGeetestOptions): Promise<GeetestPage> {
  const timeout = options.timeoutMs ?? 45_000;
  const session = await launchSession({
    headless: options.headless ?? false,
    proxyServer: 'http://127.0.0.1:' + options.proxyPort,
    viewport: options.viewport,
    userAgent: options.userAgent
  });

  // What came instead of a challenge, so a timeout can say why (no IPs: only status and GeeTest's codes).
  const misses: string[] = [];
  const loads = queue<Challenge>('challenge', misses);
  const verdicts = queue<Verdict>('verdict');
  session.page.on('response', (res: Response) => {
    const url = res.url();
    const isLoad = url.includes('gcaptcha4.geetest.com/load');
    const isVerify = url.includes('gcaptcha4.geetest.com/verify');
    if (!isLoad && !isVerify) return;
    res
      .text()
      .then((body) => {
        if (isLoad) {
          const challenge = parseLoad(body);
          if (challenge) loads.push(challenge);
          else {
            const d = jsonpData(body);
            const keys = ['status', 'code', 'msg', 'captcha_type'].filter((k) => d?.[k] !== undefined);
            misses.push(`load http ${res.status()} ${keys.map((k) => k + '=' + String(d![k]).slice(0, 60)).join(' ') || 'unparsed'}`);
          }
        } else {
          const verdict = parseVerify(body);
          if (verdict) verdicts.push(verdict);
          // A captcha of several puzzles sends the next one with the verdict.
          const following = verdict && verdict.result !== 'success' && parseLoad(body);
          if (following) loads.push(following);
        }
      })
      .catch(() => {});
  });
  session.page.on('requestfailed', (req) => {
    if (req.url().includes('gcaptcha4.geetest.com/load')) misses.push('load failed: ' + (req.failure()?.errorText ?? '?'));
  });

  try {
    await session.page.goto('https://' + options.targetHost + '/', { waitUntil: 'domcontentloaded', timeout });
    await session.page.waitForSelector(START_BUTTON, { timeout });
    return { page: session.page, nextChallenge: loads.next, nextVerdict: verdicts.next, close: session.close };
  } catch (err) {
    await session.close();
    throw err;
  }
}

/** Items arriving from network events, handed out in order to whoever waits. */
function queue<T>(name: string, misses: string[] = []): { push(item: T): void; next(timeoutMs: number): Promise<T> } {
  const ready: T[] = [];
  const waiters: Array<(item: T) => void> = [];
  return {
    push(item: T): void {
      const waiter = waiters.shift();
      if (waiter) waiter(item);
      else ready.push(item);
    },
    next(timeoutMs: number): Promise<T> {
      const item = ready.shift();
      if (item !== undefined) return Promise.resolve(item);
      return new Promise((resolve, reject) => {
        const waiter = (value: T): void => {
          clearTimeout(timer);
          resolve(value);
        };
        const timer = setTimeout(() => {
          const i = waiters.indexOf(waiter);
          if (i >= 0) waiters.splice(i, 1);
          const why = misses.length ? ' (' + misses.slice(-3).join('; ') + ')' : ' (no /load seen)';
          reject(new Error('no GeeTest ' + name + ' within ' + timeoutMs + ' ms' + why));
        }, timeoutMs);
        waiters.push(waiter);
      });
    }
  };
}
