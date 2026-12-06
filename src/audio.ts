// PixEcho SSTV — standard SSTV tones, fast digital FSK, ROW-major top→down (Robot36 scan).
// Freqs: 1100=0, 1200=sync, 1500=1, 1900=VIS, 2300=EOC
// VIS 40 = Robot36 label. Payload: Y-only mono, 4-bit (16 levels), row-major: each row is
// preceded by a 1200Hz sync, pixels left→right, rows top→down — so the receiver
// paints scanlines top→down with a bright edge, recognizable after the first rows.
// After VIS, 6 header bytes (mode, W16BE, H16BE, checksum) are sent as SSTV data
// bits so arbitrary widths (Original = native size, >255px) work.
// Mode 0 = raw nibbles (4 bits/pixel). Mode 1 = RLE: per-row runs of
// (12-bit count + 4-bit level) = 16 bits/run, auto-selected when smaller —
// flat/simple images (most sent images) compress 10–50× and arrive in seconds.
// Timing: BIT 5ms (200 baud). 3ms bits could not be discriminated reliably
// over air (1100 vs 1200 Hz needs a longer window than a 3ms bit) —
// reliability over headline speed. Simple images still arrive in seconds via RLE.

export const F0 = 1100;
export const FSYNC = 1200;
export const F1 = 1500;
export const FVIS = 1900;
export const FEOC = 2300;

export const BIT_MS = 5;
export const VIS_BIT_MS = 30;
export const SYNC_MS = 10;
export const LEADER1_MS = 300;
export const LEADER2_MS = 300;
export const EOC_MS = 300;
export const DEFAULT_WIDTH = 96;
export const MAX_WIDTH = 192; // scaled S/M/L/Full cap; Original is uncapped (native)
export const MIN_WIDTH = 8;
export const MAX_DIM = 8192; // header (16-bit) + receiver allocation guard
export const BITS_PER_PIXEL = 4;
export const MODE_RAW = 0;
export const MODE_RLE = 1;
export const VIS_CODE = 40; // Robot36
export const RESOLUTIONS = [
  { id: "small", label: "S", width: 48 },
  { id: "medium", label: "M", width: 96 },
  { id: "large", label: "L", width: 128 },
  { id: "full", label: "Full", width: 192 },
  { id: "original", label: "Original", width: 0 }, // 0 = native, no resize/compression
] as const;
export type ResId = (typeof RESOLUTIONS)[number]["id"];

// RLE runs per row: (12-bit count + 4-bit level) = 2 bytes per run.
export function rleRows(width: number, height: number, pixels: Uint8Array): { runs: number[][]; totalBits: number } {
  const all: number[][] = [];
  let total = 0;
  for (let y = 0; y < height; y++) {
    const base = y * width;
    const rowRuns: number[] = [];
    let x = 0;
    while (x < width) {
      const lvl = pixels[base + x] & 15;
      let x2 = x + 1;
      while (x2 < width && (pixels[base + x2] & 15) === lvl && x2 - x < 4095) x2++;
      rowRuns.push((x2 - x) * 16 + lvl); // pack count+level into one 16-bit token
      x = x2;
    }
    total += rowRuns.length * 16;
    all.push(rowRuns);
  }
  return { runs: all, totalBits: total };
}

export function chooseMode(width: number, height: number, pixels: Uint8Array): { mode: number; rle: ReturnType<typeof rleRows> } {
  const rle = rleRows(width, height, pixels);
  const rawBits = width * height * BITS_PER_PIXEL;
  return { mode: rle.totalBits < rawBits ? MODE_RLE : MODE_RAW, rle };
}

export function estimateSSTVms(width: number, height: number, mode: number = MODE_RAW, rleBits?: number): number {
  const overhead = LEADER1_MS + 10 + LEADER2_MS + 10 + 10 + 10 + 10 * VIS_BIT_MS + 48 * BIT_MS + EOC_MS;
  const payloadBits = mode === MODE_RLE && rleBits != null ? rleBits : width * height * BITS_PER_PIXEL;
  return overhead + height * SYNC_MS + payloadBits * BIT_MS;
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
function headerBytes(mode: number, width: number, height: number, pixels: Uint8Array) {
  return [mode, (width >> 8) & 255, width & 255, (height >> 8) & 255, height & 255, checksum(pixels)];
}
// Streaming generator: never materializes millions of events for Original mode.
export function* buildSSTVSequenceGen(width: number, height: number, pixels: Uint8Array, mode?: number): Generator<ToneEvent> {
  const chosen = chooseMode(width, height, pixels);
  const m = mode ?? chosen.mode;
  yield { freq: FVIS, durationMs: LEADER1_MS };
  yield { freq: FSYNC, durationMs: 10 };
  yield { freq: FSYNC, durationMs: LEADER2_MS };
  yield { freq: FVIS, durationMs: 10 };
  yield { freq: FSYNC, durationMs: 10 };
  yield { freq: FVIS, durationMs: 10 };
  for (const b of visBits()) yield { freq: b ? F1 : F0, durationMs: VIS_BIT_MS };
  for (const byte of headerBytes(m, width, height, pixels)) {
    for (let k = 7; k >= 0; k--) yield { freq: ((byte >> k) & 1) ? F1 : F0, durationMs: BIT_MS };
  }
  // ROW-major top→down (Robot36 scan)
  for (let y = 0; y < height; y++) {
    yield { freq: FSYNC, durationMs: SYNC_MS };
    const rowStart = y * width;
    if (m === MODE_RLE) {
      const tokens = chosen.rle.runs[y];
      for (const tok of tokens) {
        for (let k = 15; k >= 0; k--) yield { freq: ((tok >> k) & 1) ? F1 : F0, durationMs: BIT_MS };
      }
    } else {
      for (let x = 0; x < width; x++) {
        const lvl = pixels[rowStart + x] & 15;
        for (let k = 0; k < BITS_PER_PIXEL; k++) yield { freq: ((lvl >> (BITS_PER_PIXEL - 1 - k)) & 1) ? F1 : F0, durationMs: BIT_MS };
      }
    }
  }
  yield { freq: FEOC, durationMs: EOC_MS };
}
export function buildSSTVSequence(width: number, height: number, pixels: Uint8Array, mode?: number): ToneEvent[] {
  return [...buildSSTVSequenceGen(width, height, pixels, mode)];
}
export function sequenceDurationMs(events: ToneEvent[]) { return events.reduce((a, b) => a + b.durationMs, 0); }

// Ideal-string simulator mirroring live row-major decoder (raw + RLE).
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
  let mode = 0, width = 0, height = 0, expectedCs = 0;
  const hb: number[] = [];
  for (let by = 0; by < 6; by++) {
    let v = 0;
    for (let k = 0; k < 8; k++) v = (v << 1) | readBit();
    hb.push(v);
  }
  mode = hb[0];
  width = (hb[1] << 8) | hb[2];
  height = (hb[3] << 8) | hb[4];
  expectedCs = hb[5];
  const pixels = new Uint8Array(width * height);
  let cy = -1; // first row sync brings cy to 0
  const maxGuard = Math.min(40_000_000, width * height * 8 + 10000);
  let guard = 0;
  while (pos < samples.length && guard++ < maxGuard) {
    const f = at(pos);
    if (f === FEOC) break;
    if (f === FSYNC) {
      pos += SYNC_MS; cy++;
      if (cy >= height) continue;
      if (mode === MODE_RLE) {
        let filled = 0;
        while (filled < width && pos < samples.length) {
          let tok = 0;
          for (let k = 0; k < 16; k++) tok = (tok << 1) | readBit();
          const count = tok >> 4, lvl = tok & 15;
          for (let c = 0; c < count && filled < width; c++) {
            pixels[cy * width + filled] = lvl;
            filled++;
          }
          if (count === 0) break;
        }
      } else {
        for (let x = 0; x < width; x++) {
          let lvl = 0;
          for (let k = 0; k < BITS_PER_PIXEL; k++) lvl = (lvl << 1) | readBit();
          pixels[cy * width + x] = lvl;
        }
      }
      continue;
    }
    pos += BIT_MS;
  }
  return { mode, width, height, pixels, checksumOk: width > 0 && checksum(pixels) === expectedCs, vis: visCode };
}
