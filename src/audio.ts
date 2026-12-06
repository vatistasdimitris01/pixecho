// PixEcho acoustic protocol — v3 (continuous frame, linear tones, voting decoder)
// Fixes v2 root causes: 15ms symbols were below FFT frequency resolution for log-spaced
// low tones, 2600Hz sync too weak for phone speakers, row-sync single-tick boundaries
// caused misalignment, duplicated header conflicted with data restart.

export const PIXEL_MS = 24;
export const SYNC_FREQ = 2050;
export const SYNC_MS = 220;
export const HEADER_SYNC_MS = 220;
export const SYNC_DETECT_MS = 110;
export const DEFAULT_WIDTH = 32;
export const MAX_WIDTH = 32;

// 16 linear tones 500-1700 Hz (80Hz steps). Linear spacing gives uniform
// frequency resolution so short symbols stay separable; all in phone-speaker sweet spot.
// Sync sits 350Hz above data max, still speaker-friendly.
export const TONE_FREQS: number[] = Array.from({ length: 16 }, (_, i) => 500 + i * 80);

export const CANDIDATE_FREQS: number[] = [...TONE_FREQS, SYNC_FREQ];

export function freqForLevel(level: number): number {
  const l = Math.max(0, Math.min(15, level | 0));
  return TONE_FREQS[l];
}

export function levelForFreq(freq: number): number {
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < 16; i++) {
    const d = Math.abs(freq - TONE_FREQS[i]);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

export function isSyncFreq(freq: number): boolean {
  return Math.abs(freq - SYNC_FREQ) < 200;
}

export type ToneEvent = { freq: number; durationMs: number };

export function checksum(pixels: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < pixels.length; i++) s = (s + pixels[i]) & 255;
  return s;
}

export function parseHeaderNibbles(nibbles: number[]): {
  width: number;
  height: number;
  checksum: number;
} | null {
  if (!nibbles || nibbles.length < 6) return null;
  const n = nibbles.slice(0, 6);
  for (const v of n) if (!Number.isInteger(v) || v < 0 || v > 15) return null;
  const width = (n[0] << 4) | n[1];
  const height = (n[2] << 4) | n[3];
  const cs = (n[4] << 4) | n[5];
  if (width < 1 || width > 32 || height < 1 || height > 32) return null;
  return { width, height, checksum: cs };
}

export function headerNibblesFor(width: number, height: number, pixels: Uint8Array): number[] {
  const cs = checksum(pixels);
  return [(width >> 4) & 15, width & 15, (height >> 4) & 15, height & 15, (cs >> 4) & 15, cs & 15];
}

export function buildToneSequence(width: number, height: number, pixels: Uint8Array): ToneEvent[] {
  const events: ToneEvent[] = [];
  const hn = headerNibblesFor(width, height, pixels);
  // Single sync + single header, then data as one continuous stream (no gaps, no row sync).
  // Receiver knows w*h after header and counts fixed slots — no fragile row-boundary detection.
  events.push({ freq: SYNC_FREQ, durationMs: SYNC_MS });
  for (const n of hn) events.push({ freq: freqForLevel(n), durationMs: PIXEL_MS });
  for (let i = 0; i < pixels.length; i++) {
    events.push({ freq: freqForLevel(pixels[i]), durationMs: PIXEL_MS });
  }
  return events;
}

export function sequenceDurationMs(events: ToneEvent[]): number {
  return events.reduce((a, b) => a + b.durationMs, 0);
}

// Simulate decoder on an ideal 1ms sample stream (mirrors v3 live logic)
export function decodeSequence(events: ToneEvent[]): {
  width: number;
  height: number;
  pixels: Uint8Array;
  checksumOk: boolean;
  header: ReturnType<typeof parseHeaderNibbles>;
} {
  const samples: number[] = [];
  for (const e of events) {
    const n = Math.round(e.durationMs);
    for (let i = 0; i < n; i++) samples.push(e.freq);
  }
  let idx = 0;
  let header: ReturnType<typeof parseHeaderNibbles> = null;
  let width = 0;
  let height = 0;
  let expectedCs = 0;
  let dataIdx: number | null = null;
  for (let attempt = 0; attempt < 2 && !header; attempt++) {
    while (idx < samples.length && !isSyncFreq(samples[idx])) idx++;
    let syncLen = 0;
    while (idx + syncLen < samples.length && isSyncFreq(samples[idx + syncLen])) syncLen++;
    if (syncLen < SYNC_DETECT_MS) continue;
    idx += syncLen;
    const nibbles: number[] = [];
    for (let k = 0; k < 6; k++) {
      const slice = samples.slice(idx, idx + PIXEL_MS);
      if (!slice.length) break;
      const avgFreq = slice.reduce((a, b) => a + b, 0) / slice.length;
      nibbles.push(levelForFreq(avgFreq));
      idx += PIXEL_MS;
    }
    header = parseHeaderNibbles(nibbles);
    if (header) {
      width = header.width;
      height = header.height;
      expectedCs = header.checksum;
      dataIdx = idx;
      break;
    }
  }
  const pixels = new Uint8Array(width * height);
  if (dataIdx !== null) {
    idx = dataIdx;
    let pos = 0;
    for (let i = 0; i < width * height; i++) {
      if (idx + PIXEL_MS > samples.length) break;
      const slice = samples.slice(idx, idx + PIXEL_MS);
      const avgFreq = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
      pixels[pos++] = levelForFreq(avgFreq);
      idx += PIXEL_MS;
    }
  }
  return { width, height, pixels, checksumOk: width > 0 && checksum(pixels) === expectedCs, header };
}
