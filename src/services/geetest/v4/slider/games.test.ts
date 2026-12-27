import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ballPath, beeStops, findSwap, followCup, type Film, type Point } from './games.js';

test('gobang moves the spare item into the gap', () => {
  const board = [[0, 0, 4, 0, 0], [0, 2, 4, 0, 0], [3, 1, 0, 3, 1], [2, 4, 4, 3, 0], [0, 0, 4, 3, 3]];
  assert.deepEqual(findSwap(board, true), [[3, 1], [2, 2]]);
  assert.equal(findSwap([[1, 0], [0, 0]], true), null);
});

test('iconcrush swaps two neighbours', () => {
  assert.deepEqual(findSwap([[0, 1, 3], [3, 3, 0], [1, 0, 1]], false), [[0, 2], [1, 2]]);
});

const W = 150, H = 130;
const film = (frames: { box?: [Point, number, number, number][] }[]): Film => ({
  width: W,
  height: H,
  times: frames.map((_, i) => i * 50),
  frames: frames.map(({ box = [] }) => {
    const f = new Uint8Array(W * H).fill(236);
    for (const [c, w, h, v] of box) for (let y = Math.round(c.y - h / 2); y < c.y + h / 2; y++) for (let x = Math.round(c.x - w / 2); x < c.x + w / 2; x++) f[y * W + x] = v;
    return f;
  })
});

test('the cup is followed through swaps in which cups overlap', () => {
  const x = [30, 75, 120];
  const frames: { box: [Point, number, number, number][] }[] = [];
  const draw = (pos: Point[], ball?: number): void => {
    frames.push({ box: [...(ball === undefined ? [] : [[{ x: ball, y: 102 }, 8, 8, 255] as [Point, number, number, number]]), ...pos.map((p): [Point, number, number, number] => [p, 30, 34, 110])] });
  };
  let slots = [0, 1, 2]; // slots[i] is where cup i is
  const still = (): Point[] => slots.map((s) => ({ x: x[s]!, y: 80 }));
  draw(still().map((p, i) => (i === 1 ? { ...p, y: 60 } : p)), x[1]);
  for (let i = 1; i <= 5; i++) draw(still().map((p, k) => (k === 1 ? { ...p, y: 60 + i * 4 } : p)));
  for (const [a, b] of [[1, 2], [0, 1], [1, 2], [0, 2]] as const) {
    const [ca, cb] = [slots.indexOf(a), slots.indexOf(b)];
    for (let t = 1; t <= 16; t++) {
      const s = t / 16;
      const pos = still();
      pos[ca] = { x: x[a]! + (x[b]! - x[a]!) * s, y: 80 - 24 * Math.sin(Math.PI * s) };
      pos[cb] = { x: x[b]! + (x[a]! - x[b]!) * s, y: 80 + 4 * Math.sin(Math.PI * s) };
      draw(pos);
    }
    slots = slots.map((s) => (s === a ? b : s === b ? a : s));
    draw(still());
  }
  assert.ok(Math.abs(followCup(film(frames))!.x - x[slots[1]!]!) < 3);
  assert.equal(followCup(film([{}, {}])), null);
});

test('the bee is at its stops in order, not on its way', () => {
  const at = (x: number, y: number) => ({ box: [[{ x, y }, 6, 6, 40]] as [Point, number, number, number][] });
  const frames = [{}, ...Array(12).fill(at(40, 40)), at(60, 50), at(80, 60), ...Array(12).fill(at(100, 70)), {}, {}];
  assert.deepEqual(beeStops(film(frames), 350)!.map((p) => Math.round(p.x / 10)), [4, 10]);
  assert.equal(beeStops(film(frames.slice(1)), 350), null);
});

test('the ball goes around the corner, inside the path', () => {
  const rgb = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const inside = (Math.abs(x - 30) <= 14 && y > 10 && y < 115) || (Math.abs(y - 100) <= 14 && x > 16 && x < 135);
    const d = (cx: number, cy: number) => Math.hypot(x - cx, y - cy);
    rgb.set(d(30, 26) < 8 ? [232, 164, 50] : d(120, 100) < 13 && d(120, 100) > 8 ? [80, 185, 150] : inside ? [210, 226, 247] : [241, 245, 250], (y * W + x) * 3);
  }
  rgb.fill(255, 0, 6); // a rounded corner shows the page behind
  const way = ballPath(rgb, W, H)!;
  assert.ok(Math.hypot(way[0]!.x - 30, way[0]!.y - 26) < 2 && Math.hypot(way.at(-1)!.x - 120, way.at(-1)!.y - 100) < 2);
  assert.ok(way.every((p) => Math.abs(p.x - 30) < 12 || Math.abs(p.y - 100) < 12));
});
