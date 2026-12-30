// Widget page for Arkose Labs (FunCaptcha).
//
// Serves a minimal page that loads the Arkose enforcement script under the
// target hostname, so the captcha widget believes it runs on the real site.
// The page is served through the local proxy, same as reCAPTCHA's.
//
// Limits:
//   - the public key must be known upfront; it cannot be discovered from the
//     target page
//   - the enforcement script URL varies by integration; the common form is
//     used as a default

import type { BrowserContext, Page } from 'patchright';
import { launchSession, type BrowserSession } from '../../../core/browser.js';

export interface WidgetPage {
  page: Page;
  session: BrowserSession;
  close(): Promise<{ browserClosed: boolean; contextClosed: boolean; error: string | null }>;
}

export interface WidgetPageOptions {
  publicKey: string;
  apiUrl?: string;
  /** The data-exchange blob captured from the real session. Without it Arkose
   *  mints a fresh challenge, which it denies for an automated/proxied page
   *  ("DENIED ACCESS"); with it, Arkose serves the real session's challenge. */
  blob?: string;
  /** The language the real challenge used, if captured. */
  language?: string;
}

export function widgetPageHtml(options: WidgetPageOptions): string {
  const baseUrl = options.apiUrl ?? 'https://client-api.arkoselabs.com';
  // The config Arkose's setConfig() receives. data.blob carries the captured
  // session blob so the challenge is the real one, not a denied fresh mint.
  const config: Record<string, unknown> = { selector: '#arkose-container', mode: 'inline' };
  if (options.blob) config.data = { blob: options.blob };
  if (options.language) config.language = options.language;
  const configJson = JSON.stringify(config);
  // The callback must be a global defined BEFORE the enforcement script loads,
  // or Arkose cannot find it and never injects the challenge. mode:'inline'
  // renders the puzzle in the container instead of a click-to-start lightbox.
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<title>Captain Arkose</title>
<script>
  window.__arkoseState = { ready: false, shown: false, token: null, error: null };
  window.setupEnforcement = function (myEnforcement) {
    window.__arkoseEnforcement = myEnforcement;
    var config = ${configJson};
    config.onReady = function () { window.__arkoseState.ready = true; };
    config.onShown = function () { window.__arkoseState.shown = true; };
    config.onCompleted = function (response) {
      window.__arkoseState.token = response.token;
      var input = document.getElementById('fc-token');
      if (input) input.value = response.token;
    };
    config.onError = function (err) {
      try { window.__arkoseState.error = JSON.stringify(err); } catch (e) { window.__arkoseState.error = String(err); }
    };
    myEnforcement.setConfig(config);
  };
</script>
<script src="${baseUrl}/v2/${options.publicKey}/api.js" data-callback="setupEnforcement"></script>
</head>
<body>
<div id="arkose-container"></div>
<input type="hidden" name="fc-token" id="fc-token" value="" />
</body>
</html>`;
}

export async function openWidgetPage(options: {
  proxyServer: string;
  url: string;
  headless: boolean;
  viewport?: { width: number; height: number };
  userAgent?: string;
  timeoutMs?: number;
}): Promise<WidgetPage> {
  const session = await launchSession({
    headless: options.headless,
    proxyServer: options.proxyServer,
    viewport: options.viewport,
    userAgent: options.userAgent,
  });

  try {
    await session.page.goto(options.url, {
      waitUntil: 'networkidle',
      timeout: options.timeoutMs ?? 30_000,
    });
  } catch (err) {
    await session.close();
    throw err;
  }

  return {
    page: session.page,
    session,
    close: () => session.close(),
  };
}
