// Vision backend for the Arkose solver.
//
// Three backends, picked by CAPTAIN_ARKOSE_VISION (or auto):
//   - 'claude-cli': shells out to the local `claude` CLI (Claude Code) in
//     print mode, which uses the machine's own Claude Code login — no API key.
//     This is the same approach as the QA dashboard's local "helper". Default
//     when no ANTHROPIC_API_KEY is set. Model: CAPTAIN_CLAUDE_MODEL (default
//     'haiku' alias).
//   - 'anthropic': the Anthropic Messages API, needs ANTHROPIC_API_KEY. Model
//     id CAPTAIN_ANTHROPIC_MODEL (default claude-haiku-5-5).
//   - 'decisions': Captain's shared decision-model client (Liquid d1 etc.)
//     through OpenRouter, the same path the other services use.
//
// Each backend returns the same actionable shape, so the solve loop does not
// care which one answered.
//
// Limits:
//   - 'claude-cli' is for running on your own machine only (same rule as the
//     helper): a Claude Code subscription login must never be shipped to a
//     shared server. A hosted deployment needs an API key or the single-owner
//     subscription pattern, not a bundled login.
//   - the puzzle image is sent to whichever model the backend reaches; keys and
//     tokens are never logged
//   - cost figures are estimates/list-price, not a separate billed amount for
//     the subscription path

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile, rm, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { usageFrom, type Usage } from '../../../core/usage.js';
import { decide, toDataUrl, noul, boxes, type Box } from '../../../core/model/decisions.js';
import { getGameImages } from './dom.js';
import type { Frame } from 'patchright';

const execFileAsync = promisify(execFile);

export interface RotationDecision {
  /** Degrees to rotate clockwise to make the image correct. 0 = leave as is. */
  degreesClockwise: number;
  usage: Usage;
  latencyMs: number;
}

export interface SelectionDecision {
  /** Zero-based index of the image to click, left-to-right, top-to-bottom. */
  index: number;
  usage: Usage;
  latencyMs: number;
}

type Backend = 'claude-cli' | 'anthropic' | 'decisions';

export function visionBackend(): Backend {
  const forced = (process.env.CAPTAIN_ARKOSE_VISION || '').toLowerCase();
  if (forced === 'claude-cli' || forced === 'anthropic' || forced === 'decisions') return forced;
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
  // No API key: use the local Claude Code login, like the dashboard helper.
  return 'claude-cli';
}

interface LLMResult {
  json: Record<string, unknown>;
  usage: Usage;
  latencyMs: number;
}

// Dispatches an image + prompt to whichever LLM backend is active and returns
// the parsed JSON object. Only 'decisions' (which speaks noul/boxes, not free
// JSON) is handled separately by the callers.
async function askVisionLLM(image: Buffer, prompt: string): Promise<LLMResult> {
  return visionBackend() === 'claude-cli' ? askClaudeCli(image, prompt) : askAnthropic(image, prompt);
}

// --- local Claude Code CLI ----------------------------------------------------

function claudeModel(): string {
  return process.env.CAPTAIN_CLAUDE_MODEL || 'haiku';
}

// Runs `claude -p` in a scratch dir, lets it Read the puzzle image, and parses
// the JSON object out of its result. Uses the machine's Claude Code login.
async function askClaudeCli(image: Buffer, prompt: string): Promise<LLMResult> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'captain-cli-'));
  const imgPath = path.join(dir, 'puzzle.png');
  await writeFile(imgPath, image);
  const started = Date.now();
  try {
    const fullPrompt =
      'Read the image file ' + imgPath + '. ' + prompt + '\n\nReply with ONLY a JSON object, no prose.';
    const { stdout } = await execFileAsync(
      'claude',
      ['-p', fullPrompt, '--allowedTools', 'Read', '--output-format', 'json', '--model', claudeModel()],
      { cwd: dir, maxBuffer: 16 * 1024 * 1024, timeout: 120_000 },
    );
    const envelope = JSON.parse(stdout) as {
      result?: string;
      total_cost_usd?: number;
      usage?: { input_tokens?: number };
    };
    const resultText = envelope.result ?? '';
    const match = resultText.match(/\{[\s\S]*\}/);
    const json = match ? (JSON.parse(match[0]) as Record<string, unknown>) : {};
    const inputTokens = envelope.usage?.input_tokens ?? 0;
    return {
      json,
      usage: usageFrom(1, inputTokens, envelope.total_cost_usd ?? 0),
      latencyMs: Date.now() - started,
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// --- Anthropic Messages API ---------------------------------------------------

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
// Rough input price per token for cost accounting only (Haiku-class).
const ANTHROPIC_COST_PER_INPUT_TOKEN = 1e-6;

function anthropicModel(): string {
  return process.env.CAPTAIN_ANTHROPIC_MODEL || 'claude-haiku-5-5';
}

async function askAnthropic(image: Buffer, prompt: string): Promise<LLMResult> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY is not set');

  const started = Date.now();
  const response = await fetch(ANTHROPIC_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: anthropicModel(),
      max_tokens: 256,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: image.toString('base64') },
            },
            { type: 'text', text: prompt + '\n\nReply with ONLY a JSON object, no prose.' },
          ],
        },
      ],
    }),
  });

  if (!response.ok) {
    const body = (await response.text().catch(() => '')).slice(0, 300);
    throw new Error('anthropic api ' + response.status + (body ? ': ' + body : ''));
  }

  const payload = (await response.json()) as {
    content?: Array<{ type: string; text?: string }>;
    usage?: { input_tokens?: number };
  };
  const text = payload.content?.find((c) => c.type === 'text')?.text ?? '';
  const match = text.match(/\{[\s\S]*\}/);
  const json = match ? (JSON.parse(match[0]) as Record<string, unknown>) : {};
  const inputTokens = payload.usage?.input_tokens ?? 0;

  return {
    json,
    usage: usageFrom(1, inputTokens, inputTokens * ANTHROPIC_COST_PER_INPUT_TOKEN),
    latencyMs: Date.now() - started,
  };
}

function numberFrom(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

// --- public API ---------------------------------------------------------------

export async function decideRotation(image: Buffer, instruction: string): Promise<RotationDecision> {
  if (visionBackend() !== 'decisions') {
    const prompt =
      'This is a captcha rotation puzzle. ' +
      (instruction ? 'Instruction: "' + instruction + '". ' : '') +
      'The image can be rotated in fixed steps using arrow buttons. ' +
      'Estimate how many degrees the image must be rotated CLOCKWISE so it is ' +
      'in the correct/upright orientation described by the instruction. ' +
      'Return {"degreesClockwise": <0-359>}. If it is already correct, return 0.';
    const result = await askVisionLLM(image, prompt);
    const degrees = Math.max(0, Math.min(359, Math.round(numberFrom(result.json.degreesClockwise, 0))));
    return { degreesClockwise: degrees, usage: result.usage, latencyMs: result.latencyMs };
  }

  // Decisions API fallback: two noul questions estimate the rotation fraction.
  const dataUrl = toDataUrl(image);
  const result = await decide({
    images: [dataUrl],
    questions: {
      upright: noul('Is this image in its correct, upright orientation? ' + instruction),
      rotation: noul(
        'How far must this image be rotated clockwise to be upright? ' +
        '0.0 = none, 0.25 = 90°, 0.5 = 180°, 0.75 = 270°. ' + instruction,
      ),
    },
  });
  const upright = result.answers.upright && 'noul' in result.answers.upright ? result.answers.upright.noul : 0.5;
  const fraction = result.answers.rotation && 'noul' in result.answers.rotation ? result.answers.rotation.noul : 0.5;
  const degrees = upright > 0.8 ? 0 : Math.round(fraction * 360);
  return { degreesClockwise: degrees, usage: result.usage, latencyMs: result.latencyMs };
}

export async function decideSelection(
  frame: Frame,
  image: Buffer,
  instruction: string,
  imageCount: number,
): Promise<SelectionDecision> {
  if (visionBackend() !== 'decisions') {
    const prompt =
      'This is a captcha image-selection puzzle with ' + imageCount + ' choices, ' +
      'numbered 0 to ' + (imageCount - 1) + ' left-to-right then top-to-bottom. ' +
      'Instruction: "' + instruction + '". ' +
      'Return {"index": <the zero-based number of the single correct choice>}.';
    const result = await askVisionLLM(image, prompt);
    const index = Math.max(0, Math.min(imageCount - 1, Math.round(numberFrom(result.json.index, 0))));
    return { index, usage: result.usage, latencyMs: result.latencyMs };
  }

  // Decisions API fallback: a box, mapped to the nearest image centre.
  const dataUrl = toDataUrl(image);
  const result = await decide({
    images: [dataUrl],
    questions: {
      target: boxes('Point to the center of the image that matches: "' + instruction + '".', 1),
    },
  });
  let index = 0;
  const answer = result.answers.target;
  if (answer && 'boxes' in answer && answer.boxes.length > 0) {
    const box: Box = answer.boxes[0];
    const cx = (box.left + box.right) / 2;
    const cy = (box.top + box.bottom) / 2;
    const images = await getGameImages(frame);
    if (images.length > 0) {
      const w = await frame.evaluate(() => document.body.clientWidth);
      const h = await frame.evaluate(() => document.body.clientHeight);
      let min = Infinity;
      for (const img of images) {
        const d = Math.hypot(cx * w - (img.x + img.width / 2), cy * h - (img.y + img.height / 2));
        if (d < min) { min = d; index = img.index; }
      }
    }
  }
  return { index, usage: result.usage, latencyMs: result.latencyMs };
}
