// Objects the model boxed in a picture: which are distinct, what each looks
// like alone, and which of them pair up with a list of wanted things.

import sharp from 'sharp';
import type { Box } from './decisions.js';

export interface Spot extends Box {
  /** Centre, as fractions of the image. */
  cx: number;
  cy: number;
}

/** Drops weaker boxes whose centre falls inside a stronger one. */
export function distinct(boxes: Box[]): Spot[] {
  const kept: Spot[] = [];
  for (const b of [...boxes].sort((a, b) => b.confidence - a.confidence)) {
    const cx = (b.left + b.right) / 2;
    const cy = (b.top + b.bottom) / 2;
    const near = kept.some((k) => Math.abs(k.cx - cx) < (k.right - k.left) / 2 && Math.abs(k.cy - cy) < (k.bottom - k.top) / 2);
    if (!near) kept.push({ ...b, cx, cy });
  }
  return kept;
}

/** The best pairs of row and column, best first, using each at most once. */
export function assign(scores: number[][], count: number): { row: number; col: number; score: number }[] {
  const all = scores.flatMap((r, row) => r.map((score, col) => ({ row, col, score }))).sort((a, b) => b.score - a.score);
  const out: typeof all = [];
  for (const p of all) {
    if (out.length === count) break;
    if (!out.some((o) => o.row === p.row || o.col === p.col)) out.push(p);
  }
  return out;
}

/** A part of a picture, given as fractions of it, on a white 300 px square. */
export const cut = (img: Buffer, size: { width: number; height: number }, b: { left: number; top: number; right: number; bottom: number }, pad = 0.015): Promise<Buffer> => {
  const left = Math.round(Math.max(0, b.left - pad) * size.width);
  const top = Math.round(Math.max(0, b.top - pad) * size.height);
  const width = Math.max(1, Math.round(Math.min(1, b.right + pad) * size.width) - left);
  const height = Math.max(1, Math.round(Math.min(1, b.bottom + pad) * size.height) - top);
  return sharp(img).extract({ left, top, width, height }).resize(300, 300, { fit: 'contain', background: '#fff' }).png().toBuffer();
};

/** Two 300 px squares next to each other, for a "is it the same" question. */
export const sideBySide = (a: Buffer, b: Buffer): Promise<Buffer> =>
  sharp({ create: { width: 620, height: 300, channels: 3, background: '#fff' } })
    .composite([{ input: a, left: 0, top: 0 }, { input: b, left: 320, top: 0 }])
    .png()
    .toBuffer();
