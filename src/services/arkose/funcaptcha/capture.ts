// Capturing a live Arkose (FunCaptcha) challenge.
//
// Arkose denies a freshly-minted challenge on an automated/proxied page
// ("DENIED ACCESS"). The solver must instead be handed the REAL session's
// data-exchange blob, captured where the challenge actually appears (the phone
// or browser running the real flow). The solver then re-opens that same
// challenge with the blob, solves it, and returns the token for the real flow
// to submit.
//
// Two capture paths, for the two places a challenge shows up:
//
//   1. captureFromPage(page): a Playwright/patchright helper. It watches for
//      the enforcement POST to /fc/gt2/public_key/<pk> and reads the blob,
//      public key and service URL straight off the request. Use this in any
//      CDP-driven browser flow (including droidrun's browser sessions).
//
//   2. arkoseCaptureSnippet(reportUrl): a JavaScript string to inject into a
//      page or WebView BEFORE Arkose loads. It wraps the enforcement's
//      setConfig to read data.blob, then POSTs the capture to reportUrl. Use
//      this where you can inject JS but not intercept the network (e.g. an
//      in-app WebView with a JS bridge).
//
// The captured fields map straight onto the solver's task input:
//   { type: 'arkose-funcaptcha', publicKey, domain, apiUrl: surl, blob,
//     userAgent }
//
// Limits:
//   - a blob is session- and time-bound: capture it and solve promptly, and
//     send the same userAgent to the solver that the real session used
//   - the blob is a secret of the real session; treat it like a token

import type { Page } from 'patchright';

export interface ArkoseCapture {
  /** The public key from the enforcement request URL. */
  publicKey: string;
  /** The service URL origin, e.g. https://roblox-api.arkoselabs.com. */
  surl: string;
  /** The data-exchange blob the real site supplied, or null if it sent none. */
  blob: string | null;
  /** The challenge language, if present. */
  language: string | null;
}

const PUBLIC_KEY_RE = /\/fc\/gt2\/public_key\/([^/?#]+)/;

/** Parses an enforcement POST body (form-urlencoded) for the blob and fields. */
export function parseEnforcementBody(url: string, body: string | null): ArkoseCapture | null {
  const match = url.match(PUBLIC_KEY_RE);
  if (!match) return null;
  const publicKey = decodeURIComponent(match[1]);
  const origin = (() => {
    try {
      return new URL(url).origin;
    } catch {
      return '';
    }
  })();
  const params = new URLSearchParams(body ?? '');
  // The site's blob rides in data[blob] (sometimes just under data).
  const blob = params.get('data[blob]') ?? params.get('blob') ?? null;
  const language = params.get('lang') ?? params.get('language') ?? null;
  return { publicKey, surl: origin, blob, language };
}

/**
 * Watches a page for the Arkose enforcement request and resolves with the
 * captured challenge. Resolves null if none appears before timeoutMs.
 */
export async function captureFromPage(page: Page, timeoutMs = 60_000): Promise<ArkoseCapture | null> {
  return new Promise<ArkoseCapture | null>((resolve) => {
    let done = false;
    const finish = (value: ArkoseCapture | null): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      page.off('request', onRequest);
      resolve(value);
    };
    const onRequest = (request: { url(): string; method(): string; postData(): string | null }): void => {
      const url = request.url();
      if (request.method() !== 'POST' || !PUBLIC_KEY_RE.test(url)) return;
      const capture = parseEnforcementBody(url, request.postData());
      if (capture) finish(capture);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    page.on('request', onRequest);
  });
}

/**
 * JavaScript to inject into a page/WebView BEFORE Arkose loads. It wraps the
 * enforcement's setConfig to read the blob, then POSTs the capture as JSON to
 * reportUrl. Returns the code as a string.
 */
export function arkoseCaptureSnippet(reportUrl: string): string {
  const target = JSON.stringify(reportUrl);
  return `(function () {
  function report(capture) {
    try {
      fetch(${target}, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(capture),
        keepalive: true
      });
    } catch (e) {}
  }
  // The site passes the enforcement object to its data-callback, then calls
  // setConfig with { data: { blob } }. Wrap setConfig to read that blob.
  var seen = false;
  function wrap(enforcement) {
    if (!enforcement || typeof enforcement.setConfig !== 'function' || enforcement.__captainWrapped) return;
    enforcement.__captainWrapped = true;
    var original = enforcement.setConfig.bind(enforcement);
    enforcement.setConfig = function (config) {
      try {
        if (!seen) {
          seen = true;
          var data = (config && config.data) || {};
          report({
            publicKey: (config && config.key) || null,
            blob: data.blob || null,
            language: (config && config.language) || null,
            userAgent: navigator.userAgent
          });
        }
      } catch (e) {}
      return original(config);
    };
  }
  // ArkoseEnforcement may already exist, or be assigned later.
  if (window.ArkoseEnforcement) wrap(window.ArkoseEnforcement);
  var current = window.ArkoseEnforcement;
  Object.defineProperty(window, 'ArkoseEnforcement', {
    configurable: true,
    get: function () { return current; },
    set: function (value) { current = value; wrap(value); }
  });
})();`;
}
