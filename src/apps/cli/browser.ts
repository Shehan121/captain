// Picks the browser that Captain drives, and downloads it if it is not there yet.
//
//   node dist/apps/cli/browser.js chromium|fingerprint-chromium
//
// The choice is stored even when the download fails: the server tries again
// when it starts, and uses Patchright's Chromium until then.

import { openBrowsers } from '../../core/browsers.js';
import { config } from '../../core/config.js';
import { BROWSERS, openSettings } from '../../core/settings.js';

const id = BROWSERS.find((name) => name === process.argv[2]);
if (!id) {
  console.error('usage: browser.js ' + BROWSERS.join('|'));
  process.exit(1);
}
const browsers = openBrowsers(config.browsersDir);
openSettings(config.settingsFile).setBrowser(id);
await browsers.install(id);
const { status, error } = browsers.list().find((browser) => browser.id === id)!;
if (status !== 'ready') {
  console.error(error ?? 'this browser has no build for this system');
  process.exit(1);
}
