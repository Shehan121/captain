// The browsers Captain can drive. Patchright's Chromium ships with it and is
// the default. fingerprint-chromium is optional, and is downloaded from its own
// GitHub release only once someone picks it.
//
// Limits:
//   - fingerprint-chromium has a Linux build for x64 only
//   - the version and its sha256 are pinned here, so a release of Captain is
//     what moves it. Its authors publish the source about a month after the binary
//   - until the download is ready, or if it fails, tasks run in Patchright's Chromium

import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { BROWSERS, type BrowserId } from './settings.js';

const run = promisify(execFile);
const OPTIONAL = 'fingerprint-chromium';
const VERSION = '158.0.8127.107';
const RELEASE = {
  url: `https://github.com/adryfish/fingerprint-chromium/releases/download/${VERSION}/ungoogled-chromium-${VERSION}-1-x86_64_linux.tar.xz`,
  sha256: 'c2a1f0aae7e04b66a9e3603275399a15c56fc701658fd9a563e0e075c8050963'
};
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;

export interface Engine {
  id: BrowserId;
  /** Left out: the one Patchright installed. */
  executablePath?: string;
  args: string[];
}

export interface BrowserInfo {
  id: BrowserId;
  status: 'ready' | 'missing' | 'installing' | 'failed' | 'unsupported';
  /** Why it failed. */
  error: string | null;
}

export interface Browsers {
  list(): BrowserInfo[];
  /** Downloads a browser that is not there yet. Never rejects; list() has the outcome. */
  install(id: BrowserId): Promise<void>;
  /** What to launch now for this choice. */
  engine(id: BrowserId): Engine;
}

export function openBrowsers(dir: string, release = RELEASE, supported = process.platform === 'linux' && process.arch === 'x64'): Browsers {
  const root = path.resolve(dir);
  const home = path.join(root, `${OPTIONAL}-${VERSION}`);
  const executablePath = path.join(home, 'chrome');
  let working: Promise<void> | null = null;
  let error: string | null = null;

  async function download(): Promise<void> {
    const temp = path.join(root, '.tmp-' + randomBytes(4).toString('hex'));
    mkdirSync(path.join(temp, 'app'), { recursive: true });
    try {
      const res = await fetch(release.url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      if (!res.ok || !res.body) throw new Error(`the download answered with status ${res.status}`);
      const hash = createHash('sha256');
      const measure = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          hash.update(chunk);
          done(null, chunk);
        }
      });
      await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), measure, createWriteStream(path.join(temp, 'browser.tar.xz')));
      if (hash.digest('hex') !== release.sha256) throw new Error('the download is damaged: its sha256 does not match');
      await run('tar', ['-xf', 'browser.tar.xz', '--strip-components=1', '-C', 'app'], { cwd: temp });
      await run(path.join(temp, 'app', 'chrome'), ['--version'], { timeout: 30_000 });
      // The installer's container may have finished the same download first.
      if (!existsSync(home)) renameSync(path.join(temp, 'app'), home);
      for (const name of readdirSync(root)) {
        if (name.startsWith(OPTIONAL + '-') && name !== path.basename(home)) rmSync(path.join(root, name), { recursive: true, force: true });
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }

  const ready = (): boolean => supported && existsSync(executablePath);

  function status(id: BrowserId): BrowserInfo['status'] {
    if (id !== OPTIONAL) return 'ready';
    if (!supported) return 'unsupported';
    if (ready()) return 'ready';
    if (working) return 'installing';
    return error ? 'failed' : 'missing';
  }

  return {
    list: () => BROWSERS.map((id) => ({ id, status: status(id), error: status(id) === 'failed' ? error : null })),
    install(id) {
      if (id !== OPTIONAL || !supported || ready()) return Promise.resolve();
      error = null;
      working ??= download()
        .catch((err: unknown) => {
          error = (err instanceof Error ? err.message : String(err)).slice(0, 200);
        })
        .finally(() => {
          working = null;
        });
      return working;
    },
    engine(id) {
      if (id !== OPTIONAL || !ready()) return { id: 'chromium', args: [] };
      return {
        id,
        executablePath,
        // The seed sets the CPU cores and memory that pages read. The drawing, audio, font and
        // size noise stays off: with it, measureText() answered a negative width (2026-12-27).
        args: [
          '--fingerprint=' + randomInt(1, 2 ** 31),
          '--fingerprint-platform=linux',
          '--disable-spoofing=canvas,audio,clientrects,font,gpu'
        ]
      };
    }
  };
}
