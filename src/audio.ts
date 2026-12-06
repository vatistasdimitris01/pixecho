// PixEcho SSTV v4 — standard SSTV tones, phone-slowed timing.
// Freqs: 1100=0, 1200=sync, 1500=1, 1900=VIS, 2300=EOC
// VIS 40 = Robot36 (standard). PixEcho-Lite sends Y-only mono, 4-bit (16
// levels) column-major for phone acoustic speed. After VIS, 3 header bytes
// (W,H,checksum) are sent as SSTV data bits so the decoder knows geometry.
// Timing is slowed vs broadcast SSTV so a phone mic FFT can separate bits.

export const F0 = 1100;
export const FSYNC = 1200;
export const F1 = 1500;
export const FVIS = 1900;
export const FEOC = 2300;

export const BIT_MS = 6;
export const VIS_BIT_MS = 120;
export const SYNC_MS = 10;
export const LEADER1_MS = 300;
export const LEADER2_MS = 300;
export const EOC_MS = 300;
export const DEFAULT_WIDTH = 96;
export const MAX_WIDTH = 192;
export const MIN_WIDTH = 8;
export const BITS_PER_PIXEL = 4;
export const VIS_CODE = 40; // Robot36
export const RESOLUTIONS = [
  { id: "small", label: "S", width: 48 },
  { id: "medium", label: "M", width: 96 },
  { id: "large", label: "L", width: 128 },
  { id: "full", label: "Full", width: 192 },
] as const;
export type ResId = (typeof RESOLUTIONS)[number]["id"];
export function estimateSSTVms(width: number, height: number): number {
  const overhead = LEADER1_MS + 10 + LEADER2_MS + 10 + 10 + 10 + 10 * VIS_BIT_MS + 24 * BIT_MS + EOC_MS;
  return overhead + width * (SYNC_MS + height * BITS_PER_PIXEL * BIT_MS);
}
export const CANDIDATE_FREQS = [F0, FSYNC, F1, FVIS, FEOC];

export type ToneEvent = { freq: number; durationMs: number };

export function checksum(pixels: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < pixels.length; i++) s = (s + pixels[i]) & 255;
  return s;
}
export function freqForBit(b: number) { return b ? F1 : F0; }
export function visBits(): number[] {
  const bits: number[] = [0];
  let p = 0;
  for (let i = 0; i < 7; i++) { const b = (VIS_CODE >> i) & 1; bits.push(b); p ^= b; }
  bits.push(p); bits.push(1);
  return bits;
}
export function parseVisBits(bits: number[]): number | null {
  if (bits.length < 10 || bits[0] !== 0 || bits[9] !== 1) return null;
  let code = 0, p = 0;
  for (let i = 0; i < 7; i++) { code |= (bits[1 + i] & 1) << i; p ^= (bits[1 + i] & 1); }
  if (bits[8] !== p) return null;
  return code;
}
function headerBytes(width: number, height: number, pixels: Uint8Array) {
  return [width & 255, height & 255, checksum(pixels)];
}
export function buildSSTVSequence(width: number, height: number, pixels: Uint8Array): ToneEvent[] {
  const ev: ToneEvent[] = [];
  const add = (f: number, d: number) => ev.push({ freq: f, durationMs: d });
  add(FVIS, LEADER1_MS); add(FSYNC, 10); add(FSYNC, LEADER2_MS); add(FVIS, 10); add(FSYNC, 10); add(FVIS, 10);
  for (const b of visBits()) add(b ? F1 : F0, VIS_BIT_MS);
  for (const byte of headerBytes(width, height, pixels)) {
    for (let k = 7; k >= 0; k--) add(((byte >> k) & 1) ? F1 : F0, BIT_MS);
  }
  for (let x = 0; x < width; x++) {
    add(FSYNC, SYNC_MS);
    for (let y = 0; y < height; y++) {
      const lvl = pixels[y * width + x] & 15;
      for (let k = 0; k < BITS_PER_PIXEL; k++) add(((lvl >> (BITS_PER_PIXEL - 1 - k)) & 1) ? F1 : F0, BIT_MS);
    }
  }
  add(FEOC, EOC_MS);
  return ev;
}
export function sequenceDurationMs(events: ToneEvent[]) { return events.reduce((a, b) => a + b.durationMs, 0); }

// Ideal-string simulator mirroring live decoder state machine.
export function decodeSSTVSequence(events: ToneEvent[]) {
  const samples: number[] = [];
  for (const e of events) for (let i = 0; i < Math.round(e.durationMs); i++) samples.push(e.freq);
  const at = (i: number) => samples[Math.max(0, Math.min(samples.length - 1, i))];
  let pos = 0;
  // find leader VIS start (first long 1900 run ~)
  while (pos < samples.length && at(pos) !== FVIS) pos++;
  pos += 300; // leader1
  if (at(pos + 5) === FSYNC) pos += 10;
  pos += 300; // leader2 (sync)
  if (at(pos + 5) === FVIS) pos += 10;
  if (at(pos + 5) === FSYNC) pos += 10;
  if (at(pos + 5) === FVIS) pos += 10;
  const vis: number[] = [];
  for (let k = 0; k < 10; k++) {
    const f = at(pos + Math.floor(VIS_BIT_MS / 2));
    vis.push(f === F1 ? 1 : 0);
    pos += VIS_BIT_MS;
  }
  const visCode = parseVisBits(vis);
  const readBit = () => { const f = at(pos + Math.floor(BIT_MS / 2)); pos += BIT_MS; return f === F1 ? 1 : 0; };
  let width = 0, height = 0, expectedCs = 0;
  for (let by = 0; by < 3; by++) {
    let v = 0;
    for (let k = 0; k < 8; k++) v = (v << 1) | readBit();
    if (by === 0) width = v; else if (by === 1) height = v; else expectedCs = v;
  }
  const pixels = new Uint8Array(width * height);
  let cx = -1, cy = 0; // first column sync brings cx to 0
  let guard = 0;
  while (pos < samples.length && guard++ < 200000) {
    const f = at(pos);
    if (f === FEOC) break;
    if (f === FSYNC) { pos += SYNC_MS; cx++; cy = 0; continue; }
    if (cx >= width) break;
    let lvl = 0;
    for (let k = 0; k < BITS_PER_PIXEL; k++) lvl = (lvl << 1) | readBit();
    pixels[cy * width + cx] = lvl;
    cy++;
  }
  return { width, height, pixels, checksumOk: width > 0 && checksum(pixels) === expectedCs, vis: visCode };
}
