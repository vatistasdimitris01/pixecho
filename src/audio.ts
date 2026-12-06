// PixEcho acoustic protocol — v2 (header duplicated for robustness, live-fast)
export const PIXEL_MS = 15;
export const ROW_SYNC_MS = 24;
export const SYNC_FREQ = 2600;
export const SYNC_MS = 350;
export const HEADER_SYNC_MS = 140;
export const SYNC_DETECT_MS = 110;
export const DEFAULT_WIDTH = 32;
export const MAX_WIDTH = 32;

// 16 log-spaced data tones 550–1800 Hz. Sync is separate so it never decodes as a pixel.
export const TONE_FREQS: number[] = Array.from({ length: 16 }, (_, i) => {
  return 550 * Math.pow(1800 / 550, i / 15);
});

export const CANDIDATE_FREQS: number[] = [...TONE_FREQS, SYNC_FREQ];

export function freqForLevel(level: number): number {
  const l = Math.max(0, Math.min(15, level | 0));
  return TONE_FREQS[l];
}

export function levelForFreq(freq: number): number {
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < 16; i++) {
    const d = Math.abs(Math.log(freq) - Math.log(TONE_FREQS[i]));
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

// Pure header parsing (shared by live decoder + simulation test)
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
  // Sync + header twice (robust header retry on real phones)
  for (let pass = 0; pass < 2; pass++) {
    events.push({ freq: SYNC_FREQ, durationMs: pass === 0 ? SYNC_MS : HEADER_SYNC_MS });
    for (const n of hn) events.push({ freq: freqForLevel(n), durationMs: PIXEL_MS });
  }
  // Data: row sync + pixels per row (continuous tones, no gaps)
  for (let y = 0; y < height; y++) {
    events.push({ freq: SYNC_FREQ, durationMs: ROW_SYNC_MS });
    for (let x = 0; x < width; x++) {
      events.push({ freq: freqForLevel(pixels[y * width + x]), durationMs: PIXEL_MS });
    }
  }
  return events;
}

export function sequenceDurationMs(events: ToneEvent[]): number {
  return events.reduce((a, b) => a + b.durationMs, 0);
}

// --- Simulate decoder on an ideal 1ms sample stream (unit-test guard for header + pixels) ---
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
  // Find first sync run, skip it, read header — if invalid, skip to next sync and retry (mirrors live retry).
  let idx = 0;
  let header: ReturnType<typeof parseHeaderNibbles> = null;
  let width = 0;
  let height = 0;
  let expectedCs = 0;
  let dataIdx: number | null = null;
  for (let attempt = 0; attempt < 2 && !header; attempt++) {
    while (idx < samples.length && !isSyncFreq(samples[idx])) idx++;
    // skip sync tone length: use remaining sync run length
    let syncLen = 0;
    while (idx + syncLen < samples.length && isSyncFreq(samples[idx + syncLen])) syncLen++;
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
      // Skip duplicated second header if present (mirrors live receiver long-sync restart)
      {
        let v = idx;
        let syncLen2 = 0;
        while (v + syncLen2 < samples.length && isSyncFreq(samples[v + syncLen2])) syncLen2++;
        if (syncLen2 >= 40) {
          const v2 = v + syncLen2;
          const nib2: number[] = [];
          for (let k = 0; k < 6; k++) {
            const sl = samples.slice(v2 + k * PIXEL_MS, v2 + (k + 1) * PIXEL_MS);
            if (!sl.length) break;
            nib2.push(levelForFreq(sl.reduce((a, b) => a + b, 0) / sl.length));
          }
          const p2 = parseHeaderNibbles(nib2);
          if (p2 && p2.width === width && p2.height === height) {
            dataIdx = v2 + 6 * PIXEL_MS;
          }
        }
      }
      break;
    }
  }
  const pixels = new Uint8Array(width * height);
  if (dataIdx !== null) {
    idx = dataIdx;
    let pos = 0;
    for (let y = 0; y < height; y++) {
      idx += ROW_SYNC_MS;
      for (let x = 0; x < width; x++) {
        if (idx + PIXEL_MS > samples.length) break;
        const slice = samples.slice(idx, idx + PIXEL_MS);
        const avgFreq = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
        pixels[pos++] = levelForFreq(avgFreq);
        idx += PIXEL_MS;
      }
    }
  }
  return { width, height, pixels, checksumOk: width > 0 && checksum(pixels) === expectedCs, header };
}
