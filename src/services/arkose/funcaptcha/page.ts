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

export function widgetPageHtml(publicKey: string, apiUrl?: string): string {
  const baseUrl = apiUrl ?? 'https://client-api.arkoselabs.com';
  return `<!DOCTYPE html>
<html>
<head><title>Captain Arkose</title></head>
<body>
<div id="arkose-container"></div>
<input type="hidden" name="fc-token" id="fc-token" value="" />
<script src="${baseUrl}/v2/${publicKey}/api.js"
  data-callback="arkoseCallback"
  async defer></script>
<script>
function arkoseCallback(enforcement) {
  enforcement.setConfig({
    selector: '#arkose-container',
    onCompleted: function(response) {
      document.getElementById('fc-token').value = response.token;
    },
    onReady: function() {},
    onShown: function() {},
    onError: function() {}
  });
}
</script>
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
