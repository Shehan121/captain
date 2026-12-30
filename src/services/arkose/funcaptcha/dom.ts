// DOM interaction for Arkose Labs (FunCaptcha) challenges.
//
// Reads the challenge state from the Arkose iframe and interacts with the
// puzzle elements. The selectors are based on FunCaptcha's public DOM
// structure, which uses stable class names and data attributes.
//
// Limits:
//   - Arkose updates its DOM periodically; selectors may need maintenance
//   - the challenge frame is nested: enforcement iframe > challenge iframe
//   - image sources are never logged or stored

import type { Frame, Page } from 'patchright';

export interface ChallengeState {
  hasChallenge: boolean;
  instruction: string;
  roundText: string;
  currentRound: number;
  totalRounds: number;
  imageCount: number;
  hasArrows: boolean;
  bodyText: string;
}

export interface GameImage {
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

const ENFORCEMENT_FRAME = [
  'iframe[src*="arkoselabs.com"]',
  'iframe[src*="funcaptcha.com"]',
  'iframe[data-e2e="enforcement-frame"]',
];

const CHALLENGE_FRAME = [
  'iframe[src*="fc/gc"]',
  'iframe[data-e2e="challenge-frame"]',
  'iframe[id*="CaptchaFrame"]',
];

export function enforcementFrame(page: Page): Frame | null {
  for (const frame of page.frames()) {
    const url = frame.url();
    if (url.includes('arkoselabs.com') || url.includes('funcaptcha.com')) {
      return frame;
    }
  }
  return null;
}

// The Arkose enforcement script loads asynchronously and injects its iframe a
// few seconds after the page loads, so the frame is polled for, not read once.
export async function waitForEnforcementFrame(page: Page, timeoutMs = 30_000): Promise<Frame | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const frame = enforcementFrame(page);
    if (frame) return frame;
    if (Date.now() >= deadline) return null;
    await page.waitForTimeout(400);
  }
}

// The nested challenge (game) frame appears after the enforcement frame, and
// sometimes only after the widget is shown. Polled with its own timeout.
export async function waitForChallengeFrame(page: Page, parent: Frame, timeoutMs = 20_000): Promise<Frame | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const frame = await challengeFrame(parent).catch(() => null);
    if (frame) return frame;
    if (Date.now() >= deadline) return null;
    await page.waitForTimeout(400);
  }
}

export async function challengeFrame(parent: Frame): Promise<Frame | null> {
  for (const child of parent.childFrames()) {
    const url = child.url();
    if (url.includes('fc/gc') || url.includes('fc/a')) {
      return child;
    }
  }
  for (const selector of CHALLENGE_FRAME) {
    const el = await parent.$(selector);
    if (el) {
      const frame = await el.contentFrame();
      if (frame) return frame;
    }
  }
  return null;
}

export async function readChallenge(frame: Frame): Promise<ChallengeState> {
  return frame.evaluate(() => {
    const getText = (...selectors: string[]): string => {
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el?.textContent?.trim()) return el.textContent.trim();
      }
      return '';
    };

    const instruction = getText(
      '#game_children_text .text-content',
      '#game_children_text',
      '.challenge-instructions',
      '[data-string]',
      'h2',
    );

    const roundText = getText(
      '.game-number-indicator',
      '.round-indicator',
    );

    let currentRound = 1;
    let totalRounds = 1;
    const roundMatch = roundText.match(/(\d+)\s*(?:of|\/)\s*(\d+)/i);
    if (roundMatch) {
      currentRound = parseInt(roundMatch[1]);
      totalRounds = parseInt(roundMatch[2]);
    }

    const images = document.querySelectorAll(
      '#game_challengeItem_image img, .challenge-image img, .game-image-wrapper img',
    );
    const hasArrows = !!document.querySelector(
      'a[role="button"][tabindex], .arrow-left, .arrow-right, ' +
      'a[aria-label*="rotate"], a[aria-label*="Rotate"]',
    );
    const hasChallenge = images.length > 0 || hasArrows;

    return {
      hasChallenge,
      instruction,
      roundText,
      currentRound,
      totalRounds,
      imageCount: images.length,
      hasArrows,
      bodyText: (document.body.textContent ?? '').slice(0, 300),
    };
  });
}

export async function screenshotChallenge(frame: Frame): Promise<Buffer> {
  const el = await frame.$('#game_challengeItem_image') ??
    await frame.$('.challenge-container') ??
    await frame.$('#game_children_challenge');
  if (el) return (await el.screenshot({ type: 'png' })) as Buffer;
  const page = frame.page();
  return (await page.screenshot({ type: 'png', fullPage: false })) as Buffer;
}

export async function getGameImages(frame: Frame): Promise<GameImage[]> {
  return frame.evaluate(() => {
    const images: Array<{ index: number; x: number; y: number; width: number; height: number }> = [];
    const els = document.querySelectorAll(
      '#game_challengeItem_image img, .game-image-wrapper img, .challenge-image img',
    );
    els.forEach((img, i) => {
      const rect = img.getBoundingClientRect();
      images.push({ index: i, x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    });
    return images;
  });
}

export async function clickImage(page: Page, image: GameImage): Promise<void> {
  const cx = image.x + image.width / 2;
  const cy = image.y + image.height / 2;
  await page.mouse.click(cx, cy);
}

export async function pressArrow(frame: Frame, direction: 'left' | 'right'): Promise<boolean> {
  const selectors = direction === 'left'
    ? ['a[aria-label*="left" i]', 'a[aria-label*="Left"]', '.arrow-left', 'a[tabindex]:first-of-type']
    : ['a[aria-label*="right" i]', 'a[aria-label*="Right"]', '.arrow-right', 'a[tabindex]:last-of-type'];

  for (const sel of selectors) {
    const btn = await frame.$(sel);
    if (btn && await btn.isVisible()) {
      await btn.click();
      return true;
    }
  }
  return false;
}

export async function pressSubmit(frame: Frame): Promise<boolean> {
  const selectors = [
    'button[data-theme="home.verifyButton"]',
    '#game_children_challenge button',
    '.button-submit',
    'button:has-text("Verify")',
    'button:has-text("Submit")',
    'button:has-text("Next")',
    'button:has-text("Done")',
  ];

  for (const sel of selectors) {
    const btn = await frame.$(sel);
    if (btn && await btn.isVisible()) {
      await btn.click();
      return true;
    }
  }
  return false;
}

export async function isSolved(page: Page): Promise<boolean> {
  const enforcement = enforcementFrame(page);
  if (!enforcement) return true;

  const solved = await enforcement.evaluate(() => {
    const success = document.querySelector('.success, [data-theme="game.solved"]');
    if (success) return true;
    const hidden = document.querySelector('iframe[style*="display: none"]');
    if (hidden) return true;
    return false;
  }).catch(() => false);

  return solved;
}

export async function readToken(page: Page): Promise<string> {
  return page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>(
      'input[name="fc-token"], input[name="verification-token"]',
    );
    if (input?.value) return input.value;
    const w = window as unknown as Record<string, unknown>;
    if (typeof w.ArkoseEnforcement === 'object' && w.ArkoseEnforcement) {
      const ae = w.ArkoseEnforcement as Record<string, () => string>;
      if (typeof ae.getToken === 'function') return ae.getToken();
    }
    return '';
  }).catch(() => '');
}

export async function waitForChallenge(frame: Frame, timeoutMs = 10_000): Promise<boolean> {
  try {
    await frame.waitForFunction(
      () => {
        const imgs = document.querySelectorAll(
          '#game_challengeItem_image img, .challenge-image img, canvas',
        );
        const arrows = document.querySelector('a[role="button"][tabindex]');
        return imgs.length > 0 || !!arrows;
      },
      { timeout: timeoutMs },
    );
    return true;
  } catch {
    return false;
  }
}
