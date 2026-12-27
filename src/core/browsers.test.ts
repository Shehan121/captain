// Tests for core/browsers.ts. The download comes from a server this file starts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openBrowsers } from './browsers.js';

const status = (browsers: ReturnType<typeof openBrowsers>): string => browsers.list()[1].status;

test('a damaged download leaves nothing behind, and tasks keep the default browser', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'captain-browsers-'));
  const server = http.createServer((_req, res) => res.end('not a browser')).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const browsers = openBrowsers(dir, { url, sha256: '0'.repeat(64) }, true);
  assert.equal(status(browsers), 'missing');
  const done = browsers.install('fingerprint-chromium');
  assert.equal(status(browsers), 'installing');
  await done;
  assert.equal(status(browsers), 'failed');
  assert.match(browsers.list()[1].error ?? '', /sha256/);
  assert.deepEqual(readdirSync(dir), []);
  assert.deepEqual(browsers.engine('fingerprint-chromium'), { id: 'chromium', args: [] });
});

test('a system without a build never downloads', async () => {
  const browsers = openBrowsers('unused', { url: 'http://127.0.0.1:1/', sha256: '' }, false);
  await browsers.install('fingerprint-chromium');
  assert.equal(status(browsers), 'unsupported');
  assert.equal(browsers.engine('fingerprint-chromium').id, 'chromium');
});
