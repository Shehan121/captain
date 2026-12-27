// How each GeeTest v4 puzzle other than the slide is answered in the browser.
//
//   nine, svg_icon     pick the pictures that show the wanted thing (model)
//   icon, word         click the drawings in the order asked (model)
//   winlinze, match    swap two cells of a board (games.ts)
//   canvas             cups, bee or ball path, told apart by the prompt (games.ts)
//
// Limits:
//   - voice needs speech recognition and phrase needs Chinese word order, so
//     both end as unsupported
//   - an answer of null means "not sure": the caller asks for another puzzle

import sharp from 'sharp';
import type { Page } from 'patchright';
import { humanClickBox, humanDragAlong, randomDelay, type Box2D } from '../../../../core/humanize.js';
import { boxes, decide, noul, toDataUrl, type Question } from '../../../../core/model/decisions.js';
import { assign, cut, distinct, sideBySide } from '../../../../core/model/objects.js';
import { addUsage, emptyUsage, type Usage } from '../../../../core/usage.js';
import { ballPath, beeStops, findSwap, followCup, type Cell, type Film, type Point } from './games.js';
import type { Challenge } from './page.js';

export interface Context {
  page: Page;
  pace: number;
  signal?: AbortSignal;
  fetchImage(path: string): Promise<Buffer>;
}

export interface Answer {
  /** False when nothing was sent and another puzzle is needed. */
  sent: boolean;
  usage: Usage;
  detail: Record<string, unknown>;
}

const MIN_PAIR = 0.4;
const FILM = { width: 150, height: 130 };

const paths = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string');
const unsure = (usage: Usage, detail: Record<string, unknown>): Answer => ({ sent: false, usage, detail });
const free = (detail: Record<string, unknown>, sent = true): Answer => ({ sent, usage: emptyUsage(), detail });
const round = (v: number): number => Number(v.toFixed(2));

async function boxOf(page: Page, selector: string): Promise<Box2D> {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(selector + ' has no box');
  return box;
}

const press = (ctx: Context, at: Point): Promise<unknown> => humanClickBox(ctx.page, { x: at.x - 5, y: at.y - 5, width: 10, height: 10 }, ctx.pace);

/** A prompt icon: black on nothing, so it needs a white background. */
const onWhite = (png: Buffer): Promise<Buffer> =>
  sharp(png).flatten({ background: '#fff' }).resize(260, 260, { fit: 'contain', background: '#fff' }).extend({ top: 20, bottom: 20, left: 20, right: 20, background: '#fff' }).png().toBuffer();

async function yes(image: Buffer, questions: Record<string, Question>): Promise<{ p: Record<string, number>; usage: Usage }> {
  const res = await decide({ images: [toDataUrl(image)], questions });
  return { p: Object.fromEntries(Object.entries(res.answers).map(([k, a]) => [k, 'noul' in a ? a.noul : 0])), usage: res.usage };
}

/** The tiles to press in a grid: the best `count` pictures. */
async function pickTiles(ctx: Context, c: Challenge): Promise<Answer> {
  const { page, pace } = ctx;
  const svg = c.captchaType === 'svg_icon';
  const selector = svg ? '.geetest_svg_container [class*=geetest_frame_active] rect[class*=geetest_grid]' : '.geetest_nine .geetest_item';
  await page.locator(selector).first().waitFor({ state: 'visible', timeout: 10_000 });
  await randomDelay(300, 400);
  const want = Number(c.data.nine_nums ?? (await page.locator('.geetest_text_tips').first().textContent())?.match(/\d+/)?.[0] ?? 1);
  const [asked] = paths(svg ? c.data.answer_path : c.data.ques);
  if (!asked) return free({ error: 'no prompt picture' }, false);
  const icon = await onWhite(await ctx.fetchImage(asked));
  const tiles: Box2D[] = [];
  for (const el of await page.locator(selector).all()) {
    const b = await el.boundingBox();
    if (b && b.width > 20 && !tiles.some((t) => Math.abs(t.x - b.x) < 5 && Math.abs(t.y - b.y) < 5)) tiles.push(b);
  }
  let usage = emptyUsage();
  const scores = await Promise.all(tiles.map(async (t) => {
    // The svg icons are small in the middle of their cell.
    const side = Math.min(t.width, t.height) * 0.45;
    const clip = svg ? { x: t.x + (t.width - side) / 2, y: t.y + (t.height - side) / 2, width: side, height: side } : t;
    const shot = await page.screenshot({ clip, scale: 'device', style: '#captain-cursor{display:none}' });
    const tile = await sharp(shot).resize(300, 300, { fit: 'contain', background: '#fff', kernel: 'lanczos3' }).png().toBuffer();
    const { p, usage: u } = await yes(await sideBySide(icon, tile), {
      same: noul(svg
        ? 'Two icons side by side. Do both show the same symbol?'
        : 'The left picture is an icon of an object. The right picture is a photo. Does the photo show that kind of object?')
    });
    usage = addUsage(usage, u);
    return p.same ?? 0;
  }));
  const order = scores.map((s, i) => ({ s, i })).sort((a, b) => b.s - a.s).slice(0, want);
  const detail = { want, scores: scores.map(round) };
  if (order.length < want || order.at(-1)!.s < 0.2) return unsure(usage, detail);
  for (const { i } of order) {
    await humanClickBox(page, tiles[i]!, pace);
    await randomDelay(150 * pace, 350 * pace);
  }
  await submit(ctx);
  return { sent: true, usage, detail };
}

/** Clicks the drawings on the photo in the order of the prompt pictures. */
async function clickInOrder(ctx: Context, c: Challenge): Promise<Answer> {
  const { page, pace } = ctx;
  await page.locator('.geetest_click .geetest_bg').waitFor({ state: 'visible', timeout: 10_000 });
  const [photo] = paths(c.data.imgs);
  const asked = paths(c.data.ques);
  if (!photo || asked.length === 0) return free({ error: 'no pictures' }, false);
  const [raw, icons] = await Promise.all([ctx.fetchImage(photo), Promise.all(asked.map(async (q) => onWhite(await ctx.fetchImage(q))))]);
  const meta = await sharp(raw).metadata();
  const size = { width: (meta.width ?? 300) * 3, height: (meta.height ?? 200) * 3 };
  const img = await sharp(raw).resize(size.width, size.height).png().toBuffer();
  const noun = c.captchaType === 'word' ? 'Chinese character' : 'icon or symbol';
  const found = await decide({
    images: [toDataUrl(img)],
    questions: {
      a: boxes(`Every ${noun} drawn on top of this photo.`, 12),
      b: boxes(`Each separate coloured line-drawn ${noun}, including rotated ones.`, 12)
    }
  });
  let usage = found.usage;
  const spots = distinct(Object.values(found.answers).flatMap((a) => ('boxes' in a ? a.boxes : [])))
    .filter((s) => s.confidence > 0.3 && s.right - s.left < 0.45 && s.bottom - s.top < 0.55);
  if (spots.length < asked.length) return unsure(usage, { found: spots.length });
  const crops = await Promise.all(spots.map((s) => cut(img, size, s, 0.01)));
  const scores = await Promise.all(icons.map((icon) => Promise.all(crops.map(async (crop) => {
    const { p, usage: u } = await yes(await sideBySide(icon, crop), {
      same: noul(`Two pictures side by side. The right one is hand-drawn in colour and may be rotated. Do both show the same ${noun}?`)
    });
    usage = addUsage(usage, u);
    return p.same ?? 0;
  }))));
  const pairs = assign(scores, asked.length).sort((a, b) => a.row - b.row);
  const detail = { found: spots.length, scores: pairs.map((p) => round(p.score)) };
  if (pairs.some((p) => p.score < MIN_PAIR)) return unsure(usage, detail);
  const area = await boxOf(page, '.geetest_click .geetest_bg');
  for (const { col } of pairs) {
    await press(ctx, { x: area.x + spots[col]!.cx * area.width, y: area.y + spots[col]!.cy * area.height });
    await randomDelay(200 * pace, 450 * pace);
  }
  await submit(ctx);
  return { sent: true, usage, detail };
}

/** Presses the OK button, if this puzzle has one that is ready. */
async function submit(ctx: Context): Promise<void> {
  const button = ctx.page.locator('.geetest_submit:not(.geetest_disable)').first();
  const box = await button.waitFor({ state: 'visible', timeout: 1_500 }).then(() => button.boundingBox(), () => null);
  if (box) await humanClickBox(ctx.page, box, ctx.pace);
}

async function swapCells(ctx: Context, c: Challenge): Promise<Answer> {
  const gobang = c.captchaType === 'winlinze';
  const board = c.data.ques as number[][];
  const swap = Array.isArray(board) && board.every(Array.isArray) ? findSwap(board, gobang) : null;
  if (!swap) return free({ board }, false);
  // The board's own names for its cells, in the order of the data.
  const cell = ([a, b]: Cell): string => `.geetest_${c.captchaType} .geetest_item-${a}-${b}`;
  await ctx.page.locator(cell(swap[0])).first().waitFor({ state: 'visible', timeout: 10_000 });
  await randomDelay(250, 400);
  for (const at of swap) {
    await humanClickBox(ctx.page, await boxOf(ctx.page, cell(at)), ctx.pace);
    await randomDelay(250, 450);
  }
  return free({ swap });
}

/** Films the canvas, small and grey, until it has moved and then stood still. */
export async function filmCanvas(page: Page): Promise<Film & { seconds: number }> {
  const shot = await page.evaluate(async ({ width, height }) => {
    const small = document.createElement('canvas');
    small.width = width;
    small.height = height;
    const g = small.getContext('2d', { willReadFrequently: true })!;
    const start = performance.now();
    const frames: Uint8Array[] = [];
    const times: number[] = [];
    let changed = start;
    let moved = false;
    while (performance.now() - start < 20_000) {
      await new Promise(requestAnimationFrame);
      const source = document.querySelector<HTMLCanvasElement>('canvas.geetest_canvas_surface');
      if (!source) break;
      g.drawImage(source, 0, 0, width, height);
      const { data } = g.getImageData(0, 0, width, height);
      const grey = new Uint8Array(width * height);
      const last = frames.at(-1);
      let differ = 0;
      for (let p = 0; p < grey.length; p++) {
        grey[p] = (data[p * 4]! * 299 + data[p * 4 + 1]! * 587 + data[p * 4 + 2]! * 114) / 1000;
        if (last && Math.abs(last[p]! - grey[p]!) > 8) differ++;
      }
      frames.push(grey);
      const now = performance.now();
      times.push(now - start);
      if (differ > 3) {
        changed = now;
        moved = true;
      }
      // The bee rests on a flower and the cups between two swaps for less than this.
      if (now - changed > (moved ? 1_800 : 6_000)) break;
    }
    const text: string[] = [];
    for (const f of frames) for (let i = 0; i < f.length; i += 8192) text.push(String.fromCharCode(...f.subarray(i, i + 8192)));
    return { times, base64: btoa(text.join('')), seconds: (performance.now() - start) / 1000 };
  }, FILM);
  const all = new Uint8Array(Buffer.from(shot.base64, 'base64'));
  const each = FILM.width * FILM.height;
  return { ...FILM, seconds: shot.seconds, times: shot.times, frames: shot.times.map((_, i) => all.subarray(i * each, (i + 1) * each)) };
}

async function playCanvas(ctx: Context): Promise<Answer> {
  const { page } = ctx;
  const surface = 'canvas.geetest_canvas_surface';
  await page.locator(surface).waitFor({ state: 'visible', timeout: 10_000 });
  const prompt = (await page.locator('.geetest_canvas_prompt').textContent()) ?? '';
  const game = /\bcup/i.test(prompt) ? 'cups' : /\bbee\b/i.test(prompt) ? 'bee' : /\bpath\b/i.test(prompt) ? 'path' : null;
  if (!game) return free({ prompt: prompt.slice(0, 120) }, false);

  if (game === 'path') {
    const area = await boxOf(page, surface);
    const png = await page.screenshot({ clip: area, style: '#captain-cursor{display:none}' });
    const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const way = ballPath(data, info.width, info.height);
    if (!way) return free({ game }, false);
    const scale = area.width / info.width;
    const points = way.filter((_, i) => i % 5 === 0 || i === way.length - 1).map((p) => ({ x: area.x + p.x * scale, y: area.y + p.y * scale }));
    await humanDragAlong(page, points, ctx.pace);
    return free({ game, steps: points.length });
  }

  const film = await filmCanvas(page);
  const fps = film.frames.length / film.seconds;
  const area = await boxOf(page, surface);
  const place = (p: Point, down = 0): Point => ({ x: area.x + ((p.x + 0.5) / FILM.width) * area.width, y: area.y + ((p.y + 0.5) / FILM.height) * area.height + down });
  if (game === 'cups') {
    const cup = followCup(film);
    if (!cup) return free({ game, fps: Math.round(fps) }, false);
    await press(ctx, place(cup));
    return free({ game, fps: Math.round(fps) });
  }
  // It sits a little above the middle of the flower, and rests for about 0.8 s.
  const stops = (beeStops(film, 350) ?? []).map((p) => place(p, 11));
  const detail = { game, fps: Math.round(fps), stops: stops.length };
  if (stops.length < 2) return free(detail, false);
  const line = stops.flatMap((to, i) => {
    const from = stops[i - 1];
    // The game samples the stroke only now and then: without a rest on each flower it cuts the corner.
    const rest = Array<Point>(10).fill(to);
    if (!from) return rest;
    const steps = Math.max(4, Math.round(Math.hypot(to.x - from.x, to.y - from.y) / 6));
    return [...Array.from({ length: steps }, (_, k) => ({ x: from.x + ((to.x - from.x) * (k + 1)) / steps, y: from.y + ((to.y - from.y) * (k + 1)) / steps })), ...rest];
  });
  await humanDragAlong(page, line, ctx.pace);
  return free(detail);
}

export const answers: Record<string, (ctx: Context, c: Challenge) => Promise<Answer>> = {
  nine: pickTiles,
  svg_icon: pickTiles,
  icon: clickInOrder,
  word: clickInOrder,
  winlinze: swapCells,
  match: swapCells,
  canvas: playCanvas
};
