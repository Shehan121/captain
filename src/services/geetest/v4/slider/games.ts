// The GeeTest v4 puzzles that need no model: board games and canvas games.
//
// Everything here is pure, so it is tested without a browser.
//
// Limits:
//   - the canvas games are read by colour and brightness as GeeTest drew them
//     on 2026-12-27; a new drawing style needs new numbers here
//   - three cups that all overlap at once are followed by their speed alone

export interface Point {
  x: number;
  y: number;
}

export type Cell = [row: number, col: number];

/**
 * The two cells to swap so that a whole line holds one kind.
 * With `empty`, one item moves into an empty cell (gobang, diagonals count).
 * Without it, two neighbours trade places (iconcrush).
 */
export function findSwap(board: number[][], empty: boolean): [Cell, Cell] | null {
  const n = board.length;
  const every = [...Array(n).keys()];
  const lines: Cell[][] = every.flatMap((i) => [every.map((j): Cell => [i, j]), every.map((j): Cell => [j, i])]);
  if (empty) lines.push(every.map((i): Cell => [i, i]), every.map((i): Cell => [i, n - 1 - i]));
  const cells = every.flatMap((r) => every.map((c): Cell => [r, c]));
  for (const from of cells) {
    for (const to of cells) {
      const [a, b] = [board[from[0]]![from[1]]!, board[to[0]]![to[1]]!];
      if (a === b) continue;
      if (empty ? a === 0 || b !== 0 : Math.abs(from[0] - to[0]) + Math.abs(from[1] - to[1]) !== 1) continue;
      const after = board.map((row) => [...row]);
      after[from[0]]![from[1]] = b;
      after[to[0]]![to[1]] = a;
      const whole = lines.some((line) => line.every(([r, c]) => after[r]![c] === after[line[0]![0]]![line[0]![1]] && !(empty && after[r]![c] === 0)));
      if (whole) return [from, to];
    }
  }
  return null;
}

/** Grey pictures of a canvas over time, one byte per pixel. */
export interface Film {
  width: number;
  height: number;
  frames: Uint8Array[];
  /** When each frame was taken, in ms. */
  times: number[];
}

interface Blob {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  area: number;
}

/** The connected areas whose pixels pass the test. */
export function blobs(film: Film, frame: Uint8Array, test: (v: number) => boolean, minArea: number): Blob[] {
  const { width, height } = film;
  const seen = new Uint8Array(frame.length);
  const out: Blob[] = [];
  for (let start = 0; start < frame.length; start++) {
    if (seen[start] || !test(frame[start]!)) continue;
    seen[start] = 1;
    const stack = [start];
    const b: Blob = { x0: width, y0: height, x1: 0, y1: 0, area: 0 };
    while (stack.length) {
      const p = stack.pop()!;
      const [x, y] = [p % width, Math.floor(p / width)];
      b.area++;
      b.x0 = Math.min(b.x0, x);
      b.x1 = Math.max(b.x1, x);
      b.y0 = Math.min(b.y0, y);
      b.y1 = Math.max(b.y1, y);
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]] as const) {
        const q = ny * width + nx;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height || seen[q] || !test(frame[q]!)) continue;
        seen[q] = 1;
        stack.push(q);
      }
    }
    if (b.area >= minArea) out.push(b);
  }
  return out;
}

const middle = (b: Blob): Point => ({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 });
const gap = (a: Point, b: Point): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

/** The order of `found` that fits `expected` best. */
function pair(expected: Point[], found: Point[]): { order: Point[]; cost: number } {
  let best = { order: found, cost: Infinity };
  const walk = (order: Point[], rest: Point[], cost: number): void => {
    if (cost >= best.cost) return;
    if (rest.length === 0) best = { order, cost };
    rest.forEach((p, i) => walk([...order, p], rest.filter((_, j) => j !== i), cost + gap(expected[order.length]!, p)));
  };
  walk([], found, 0);
  return best;
}

/** Follows the cup that hides the ball. Returns its last position, or null when the ball was never seen. */
export function followCup(film: Film): Point | null {
  const isCup = (v: number): boolean => v < 160;
  let cups: Point[] = [];
  let speed: Point[] = [];
  let size = { w: 0, h: 0 };
  let ball = -1;
  for (const frame of film.frames) {
    // A ball's outline is thin; a cup is large.
    const found = blobs(film, frame, isCup, 250);
    if (cups.length === 0) {
      if (found.length < 2) continue;
      cups = found.map(middle);
      speed = cups.map(() => ({ x: 0, y: 0 }));
      const one = [...found].sort((a, b) => a.area - b.area)[0]!;
      size = { w: one.x1 - one.x0, h: one.y1 - one.y0 };
    }
    const next = cups.map((c, i) => ({ x: c.x + speed[i]!.x, y: c.y + speed[i]!.y }));
    // Two cups that overlap are one blob, and their boxes sit in opposite corners of its box.
    let choices: Point[][] = [[]];
    for (const b of found) {
      const joined = b.x1 - b.x0 > size.w + 2 || b.y1 - b.y0 > size.h + 2;
      const [l, r, t, d] = [b.x0 + size.w / 2, b.x1 - size.w / 2, b.y0 + size.h / 2, b.y1 - size.h / 2];
      const options = joined ? [[{ x: l, y: t }, { x: r, y: d }], [{ x: r, y: t }, { x: l, y: d }]] : [[middle(b)]];
      choices = choices.flatMap((c) => options.map((o) => [...c, ...o]));
    }
    const fits = choices.filter((c) => c.length === cups.length).map((c) => pair(next, c)).sort((a, b) => a.cost - b.cost)[0];
    const now = fits?.order ?? next;
    speed = now.map((p, i) => ({ x: p.x - cups[i]!.x, y: p.y - cups[i]!.y }));
    cups = now;
    if (ball < 0) {
      const white = blobs(film, frame, (v) => v >= 250, 12)[0];
      if (white) {
        const at = middle(white);
        ball = cups.map((c, i) => ({ i, d: Math.abs(c.x - at.x) })).sort((a, b) => a.d - b.d)[0]!.i;
      }
    }
  }
  return ball < 0 ? null : cups[ball]!;
}

/** The places where the bee stands still for `stillMs`, in order. Null when it was there from the start: a stop may have been missed. */
export function beeStops(film: Film, stillMs: number): Point[] | null {
  const stops: Point[] = [];
  let since = 0;
  let last: Point | null = null;
  for (const [i, frame] of film.frames.entries()) {
    let [n, x, y] = [0, 0, 0];
    frame.forEach((v, p) => {
      // Only the bee is this dark.
      if (v >= 90) return;
      n++;
      x += p % film.width;
      y += Math.floor(p / film.width);
    });
    const at: Point | null = n >= 6 ? { x: x / n, y: y / n } : null;
    if (at && i === 0) return null;
    if (!(at && last && gap(at, last) < 0.5)) since = film.times[i]!;
    last = at;
    const before = stops.at(-1);
    if (at && film.times[i]! - since >= stillMs && !(before && gap(before, at) < 9)) stops.push(at);
  }
  return stops;
}

/** The way from the gold ball to the green goal, as far from the edges of the path as it can be. Takes RGB pixels. */
export function ballPath(rgb: Uint8Array, width: number, height: number): Point[] | null {
  const at = (p: number): [number, number, number] => [rgb[p * 3]!, rgb[p * 3 + 1]!, rgb[p * 3 + 2]!];
  const total = width * height;
  const centre = (test: (r: number, g: number, b: number) => boolean): Point | null => {
    let [n, x, y] = [0, 0, 0];
    for (let p = 0; p < total; p++) {
      if (!test(...at(p))) continue;
      n++;
      x += p % width;
      y += Math.floor(p / width);
    }
    return n >= 30 ? { x: Math.round(x / n), y: Math.round(y / n) } : null;
  };
  const ball = centre((r, g, b) => r > 190 && g > 110 && b < 110);
  const goal = centre((r, g, b) => g > r + 60 && g > b + 15);
  if (!ball || !goal) return null;

  // Steps to the nearest pixel outside the path.
  // The background, read a little inside: the canvas has rounded corners, so its first pixel is the page.
  const [br, bg, bb] = at(5 * width + 5);
  const room = new Int32Array(total).fill(-1);
  let edge: number[] = [];
  for (let p = 0; p < total; p++) {
    const [r, g, b] = at(p);
    const [x, y] = [p % width, Math.floor(p / width)];
    const inside = Math.abs(r - br) + Math.abs(g - bg) + Math.abs(b - bb) > 24 || gap({ x, y }, goal) < 14 ** 2 || gap({ x, y }, ball) < 8 ** 2;
    if (inside && x > 0 && y > 0 && x < width - 1 && y < height - 1) continue;
    room[p] = 0;
    edge.push(p);
  }
  const around = [1, -1, width, -width, width + 1, width - 1, -width + 1, -width - 1];
  while (edge.length) {
    const next: number[] = [];
    for (const p of edge) {
      for (const d of around) {
        if (p + d < 0 || p + d >= total || room[p + d] !== -1) continue;
        room[p + d] = room[p]! + 1;
        next.push(p + d);
      }
    }
    edge = next;
  }

  const [from, to] = [ball.y * width + ball.x, goal.y * width + goal.x];
  for (let need = Math.min(room[from]!, room[to]!); need >= 2; need--) {
    const came = new Int32Array(total).fill(-1);
    came[from] = from;
    let front = [from];
    while (front.length && came[to] === -1) {
      const next: number[] = [];
      for (const p of front) {
        for (const d of around) {
          if (room[p + d]! < need || came[p + d] !== -1) continue;
          came[p + d] = p;
          next.push(p + d);
        }
      }
      front = next;
    }
    if (came[to] === -1) continue;
    const way: Point[] = [];
    for (let p = to; ; p = came[p]!) {
      way.push({ x: p % width, y: Math.floor(p / width) });
      if (p === from) return way.reverse();
    }
  }
  return null;
}
