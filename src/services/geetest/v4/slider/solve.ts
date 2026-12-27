// The GeeTest v4 solve loop, and how a slide is answered.
//
// One attempt: take the challenge the widget loaded, answer it by its type
// (the slide here, the rest in puzzles.ts), and read the widget's verdict. A
// failed attempt makes the widget load a new challenge, which the next attempt
// takes. For a slide: fetch the background and piece images, find the hole
// (model boxes plus a texture scan along the piece's row, see analyze.ts), and
// drag the slider by that distance.
//
// Limits:
//   - a captcha_type without an answer ends the run as no_grid
//   - the drag maps 1:1 to the piece: the piece and the slider button move
//     the same CSS distance in this widget (both run 0 to 220 px in a 300 px
//     track). Measured 20/20 accepted on gt4.geetest.com, 2026-12-18
//   - GeeTest's tolerance is a few px: drags 6 and 8 px off were rejected

import sharp from 'sharp';
import { humanClickBox, humanDrag, randomDelay } from '../../../../core/humanize.js';
import { addUsage, emptyUsage, type Usage } from '../../../../core/usage.js';
import { analyseShapes, locateShapes } from './analyze.js';
import { START_BUTTON, type Challenge, type GeetestPage } from './page.js';
import { answers, type Answer, type Context } from './puzzles.js';

const STATIC = 'https://static.geetest.com/';
/** What the model is asked to box: the holes, whatever their shape. */
export const HOLE_INSTRUCTIONS = 'Every dark semi-transparent shape in this image.';
/** Puzzles in one run, right or wrong: some captchas ask for several in a row. */
const MAX_PUZZLES = 12;

/** One puzzle. The other fields depend on its type. */
export interface Attempt {
  attempt: number;
  captchaType: string;
  result: 'success' | 'next' | 'fail' | 'no_target' | 'no_verdict';
  attemptMs: number;
  [detail: string]: unknown;
}

export interface SolveResult {
  outcome: 'success' | 'attempts_exhausted' | 'unsupported' | 'cancelled' | 'error';
  /** The widget's validate data as JSON, the token a site's backend checks. */
  validate: string | null;
  attempts: Attempt[];
  usage: Usage;
  error?: string;
}

async function answerSlide({ page, pace, fetchImage }: Context, challenge: Challenge): Promise<Answer> {
  const ypos = Number(challenge.data.ypos ?? 0);
  const [bg, slice] = await Promise.all([fetchImage(String(challenge.data.bg)), fetchImage(String(challenge.data.slice))]);
  await page.locator('.geetest_slice').waitFor({ state: 'visible', timeout: 10_000 });

  // The piece's offset inside the puzzle window, as drawn: ypos, plus the
  // sub-pixel offset the layout adds.
  const sliceTop = await page.evaluate(() => {
    const s = document.querySelector('.geetest_slice')!.getBoundingClientRect();
    const w = document.querySelector('.geetest_window')!.getBoundingClientRect();
    return s.top - w.top;
  });
  const piece = await sharp(slice).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const bgMeta = await sharp(bg).metadata();
  // The model reads a 2x image better; its boxes are fractions, so the
  // analysis still runs on the native background.
  const big = await sharp(bg)
    .resize((bgMeta.width ?? 300) * 2, (bgMeta.height ?? 200) * 2)
    .png()
    .toBuffer();
  const located = await locateShapes(big, { instructions: HOLE_INSTRUCTIONS });
  const analysis = await analyseShapes(bg, located.boxes, {
    dpr: 1,
    verify: false,
    piece: {
      x: 0,
      y: Math.round(sliceTop),
      width: piece.info.width,
      height: piece.info.height,
      rgba: new Uint8Array(piece.data)
    }
  });
  const answer: Answer = {
    sent: analysis.slide !== null,
    usage: located.usage ?? emptyUsage(),
    detail: {
      ypos,
      boxes: located.boxes.length,
      decidedBy: analysis.decidedBy ?? null,
      scan: analysis.scan ?? null,
      dx: analysis.slide?.dxCssPx ?? null,
      modelMs: located.latencyMs
    }
  };
  if (!analysis.slide) return answer;
  const handle = await page.locator('.geetest_btn').boundingBox();
  if (!handle) throw new Error('the GeeTest slider has no box');
  await humanDrag(
    page,
    handle.x + handle.width / 2 + (Math.random() - 0.5) * 16,
    handle.y + handle.height / 2 + (Math.random() - 0.5) * 12,
    analysis.slide.dxCssPx,
    pace
  );
  return answer;
}

export async function solveGeetest(options: {
  widget: GeetestPage;
  /** Answer slides only, and stop at anything else. */
  slideOnly?: boolean;
  maxAttempts?: number;
  signal?: AbortSignal;
  pace?: number;
}): Promise<SolveResult> {
  const { widget, signal } = options;
  const page = widget.page;
  const pace = options.pace ?? 1;
  const maxAttempts = options.maxAttempts ?? 3;
  const attempts: Attempt[] = [];
  let usage = emptyUsage();
  const context: Context = {
    page,
    pace,
    signal,
    fetchImage: async (path) => {
      const res = await page.request.get(STATIC + path.replace(/^\/+/, ''));
      if (!res.ok()) throw new Error('GeeTest image http ' + res.status());
      return Buffer.from(await res.body());
    }
  };

  try {
    // The first challenge loads with the page; the click only shows it.
    let challenge: Challenge = await widget.nextChallenge(15_000);
    const button = await page.locator(START_BUTTON).first().boundingBox();
    if (!button) throw new Error('the GeeTest button has no box');
    await humanClickBox(page, button, pace);

    for (let n = 1, missed = 0; missed < maxAttempts && n <= MAX_PUZZLES; n++) {
      if (signal?.aborted) return { outcome: 'cancelled', validate: null, attempts, usage };
      const started = Date.now();
      const { captchaType } = challenge;
      // "ai" shows no puzzle: the click was the answer.
      const answer = captchaType === 'slide' ? answerSlide : options.slideOnly ? undefined : captchaType === 'ai' ? null : answers[captchaType];
      if (answer === undefined) {
        return { outcome: 'unsupported', validate: null, attempts, usage, error: 'captcha_type ' + captchaType };
      }

      const next = widget.nextChallenge(25_000 + 12_000).catch(() => null);
      const given = answer ? await answer(context, challenge) : null;
      if (given) usage = addUsage(usage, given.usage);
      const record: Attempt = { attempt: n, captchaType, ...given?.detail, result: 'no_target', attemptMs: 0 };
      attempts.push(record);

      let validate: Record<string, unknown> | null = null;
      if (!given || given.sent) {
        const verdict = await widget.nextVerdict(8_000).catch(() => null);
        record.result = !verdict ? 'no_verdict' : verdict.result === 'success' ? 'success' : verdict.result === 'continue' ? 'next' : 'fail';
        validate = verdict?.seccode ?? null;
      }
      // No answer, or one the widget ignored: ask for another challenge instead of guessing.
      if (given && (record.result === 'no_target' || record.result === 'no_verdict')) {
        const refresh = await page.locator('.geetest_refresh').first().boundingBox();
        if (refresh) await humanClickBox(page, refresh, pace);
      }
      record.attemptMs = Date.now() - started;

      if (record.result === 'success' && validate) {
        // What getValidate() would return: the seccode without its captcha_id,
        // which the site adds itself when it checks.
        const { captcha_id: _id, ...fields } = validate;
        void _id;
        return { outcome: 'success', validate: JSON.stringify(fields), attempts, usage };
      }
      if (record.result !== 'next') missed++;
      if (missed >= maxAttempts) break;
      const following = await Promise.race([next, randomDelay(12_000, 12_000).then(() => null)]);
      if (!following) break;
      challenge = following;
      await randomDelay(600 * pace, 1100 * pace);
    }
    return { outcome: 'attempts_exhausted', validate: null, attempts, usage };
  } catch (err) {
    return {
      outcome: 'error',
      validate: null,
      attempts,
      usage,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 200)
    };
  }
}
