// PixEcho SSTV — standard SSTV tones, phone-slowed timing, ROW-major top→down (Robot36 scan).
// Freqs: 1100=0, 1200=sync, 1500=1, 1900=VIS, 2300=EOC
// VIS 40 = Robot36. Payload: Y-only mono, 4-bit (16 levels), row-major: each row is
// preceded by a 1200Hz sync, pixels left→right, rows top→down — so the receiver
// paints scanlines top→down with a bright edge, recognizable after the first rows.
// After VIS, 5 header bytes (W16BE, H16BE, checksum) are sent as SSTV data bits so
// arbitrary widths (Original = native size, >255px) work. Timing slowed vs broadcast
// so a phone mic FFT can separate bits.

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
export const MAX_WIDTH = 192; // scaled S/M/L/Full cap; Original is uncapped (native)
export const MIN_WIDTH = 8;
export const MAX_DIM = 8192; // header (16-bit) + receiver allocation guard
export const BITS_PER_PIXEL = 4;
export const VIS_CODE = 40; // Robot36
export const RESOLUTIONS = [
  { id: "small", label: "S", width: 48 },
  { id: "medium", label: "M", width: 96 },
  { id: "large", label: "L", width: 128 },
  { id: "full", label: "Full", width: 192 },
  { id: "original", label: "Original", width: 0 }, // 0 = native, no resize/compression
] as const;
export type ResId = (typeof RESOLUTIONS)[number]["id"];
export function estimateSSTVms(width: number, height: number): number {
  const overhead = LEADER1_MS + 10 + LEADER2_MS + 10 + 10 + 10 + 10 * VIS_BIT_MS + 40 * BIT_MS + EOC_MS;
  // row-major: height × (sync + width × 4 bits)
  return overhead + height * (SYNC_MS + width * BITS_PER_PIXEL * BIT_MS);
}
export function formatDuration(ms: number): string {
  const s = ms / 1000;
  if (s < 60) return `${Math.round(s)}s`;
  if (s < 3600) {
    const m = s / 60;
    return `${m < 10 ? m.toFixed(1) : Math.round(m)} min`;
  }
  return `${(s / 3600).toFixed(1)} h`;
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
  return [(width >> 8) & 255, width & 255, (height >> 8) & 255, height & 255, checksum(pixels)];
}
// Streaming generator: never materializes millions of events for Original mode.
export function* buildSSTVSequenceGen(width: number, height: number, pixels: Uint8Array): Generator<ToneEvent> {
  yield { freq: FVIS, durationMs: LEADER1_MS };
  yield { freq: FSYNC, durationMs: 10 };
  yield { freq: FSYNC, durationMs: LEADER2_MS };
  yield { freq: FVIS, durationMs: 10 };
  yield { freq: FSYNC, durationMs: 10 };
  yield { freq: FVIS, durationMs: 10 };
  for (const b of visBits()) yield { freq: b ? F1 : F0, durationMs: VIS_BIT_MS };
  for (const byte of headerBytes(width, height, pixels)) {
    for (let k = 7; k >= 0; k--) yield { freq: ((byte >> k) & 1) ? F1 : F0, durationMs: BIT_MS };
  }
  // ROW-major top→down (Robot36 scan)
  for (let y = 0; y < height; y++) {
    yield { freq: FSYNC, durationMs: SYNC_MS };
    const rowStart = y * width;
    for (let x = 0; x < width; x++) {
      const lvl = pixels[rowStart + x] & 15;
      for (let k = 0; k < BITS_PER_PIXEL; k++) yield { freq: ((lvl >> (BITS_PER_PIXEL - 1 - k)) & 1) ? F1 : F0, durationMs: BIT_MS };
    }
  }
  yield { freq: FEOC, durationMs: EOC_MS };
}
export function buildSSTVSequence(width: number, height: number, pixels: Uint8Array): ToneEvent[] {
  return [...buildSSTVSequenceGen(width, height, pixels)];
}
export function sequenceDurationMs(events: ToneEvent[]) { return events.reduce((a, b) => a + b.durationMs, 0); }

// Ideal-string simulator mirroring live row-major decoder.
export function decodeSSTVSequence(events: ToneEvent[]) {
  const samples: number[] = [];
  for (const e of events) for (let i = 0; i < Math.round(e.durationMs); i++) samples.push(e.freq);
  const at = (i: number) => samples[Math.max(0, Math.min(samples.length - 1, i))];
  let pos = 0;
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
  const hb: number[] = [];
  for (let by = 0; by < 5; by++) {
    let v = 0;
    for (let k = 0; k < 8; k++) v = (v << 1) | readBit();
    hb.push(v);
  }
  width = (hb[0] << 8) | hb[1];
  height = (hb[2] << 8) | hb[3];
  expectedCs = hb[4];
  const pixels = new Uint8Array(width * height);
  let cx = 0, cy = -1; // first row sync brings cy to 0
  let guard = 0;
  const maxGuard = Math.min(20_000_000, width * height * 8 + 10000);
  while (pos < samples.length && guard++ < maxGuard) {
    const f = at(pos);
    if (f === FEOC) break;
    if (f === FSYNC) { pos += SYNC_MS; cy++; cx = 0; continue; }
    if (cy < 0 || cy >= height) { pos += BIT_MS; continue; }
    if (cx >= width) { pos += BIT_MS; continue; }
    let lvl = 0;
    for (let k = 0; k < BITS_PER_PIXEL; k++) lvl = (lvl << 1) | readBit();
    pixels[cy * width + cx] = lvl;
    cx++;
  }
  return { width, height, pixels, checksumOk: width > 0 && checksum(pixels) === expectedCs, vis: visCode };
}
