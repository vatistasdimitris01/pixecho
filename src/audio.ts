// PixEcho acoustic protocol — tuned for LIVE speed (8ms/pixel, 32px wide).
export const PIXEL_MS = 8;
export const ROW_SYNC_MS = 12;
export const SYNC_FREQ = 2600;
export const SYNC_MS = 280;
export const DEFAULT_WIDTH = 32;
export const MAX_WIDTH = 32;

export const TONE_FREQS: number[] = Array.from({ length: 16 }, (_, i) => {
  return 550 * Math.pow(1800 / 550, i / 15);
});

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
  return Math.abs(freq - SYNC_FREQ) < 180;
}

export type ToneEvent = { freq: number; durationMs: number };

export function checksum(pixels: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < pixels.length; i++) s = (s + pixels[i]) & 255;
  return s;
}

export function buildToneSequence(width: number, height: number, pixels: Uint8Array): ToneEvent[] {
  const events: ToneEvent[] = [];
  events.push({ freq: SYNC_FREQ, durationMs: SYNC_MS });
  // Header: W hi/lo, H hi/lo, checksum hi/lo (each nibble = one 8ms tone) — 6 tones = 48ms
  const cs = checksum(pixels);
  const headerNibbles = [ (width >> 4) & 15, width & 15, (height >> 4) & 15, height & 15, (cs >> 4) & 15, cs & 15 ];
  for (const n of headerNibbles) events.push({ freq: freqForLevel(n), durationMs: PIXEL_MS });
  // Data: row sync + pixels per row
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

// --- Simulate decoder on a frequency sample stream (for unit test) ---
export function decodeSequence(events: ToneEvent[]): { width: number; height: number; pixels: Uint8Array; checksumOk: boolean } {
  // Expand events to 1ms samples of freq
  const samples: number[] = [];
  for (const e of events) {
    const n = Math.round(e.durationMs);
    for (let i = 0; i < n; i++) samples.push(e.freq);
  }
  // Find sync start
  let idx = 0;
  while (idx < samples.length && !isSyncFreq(samples[idx])) idx++;
  // Skip sync duration (~SYNC_MS samples)
  idx += SYNC_MS;
  // Header 6 tones of 8 samples each
  const nibbles: number[] = [];
  for (let k = 0; k < 6; k++) {
    const slice = samples.slice(idx, idx + PIXEL_MS);
    const avgFreq = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
    nibbles.push(levelForFreq(avgFreq));
    idx += PIXEL_MS;
  }
  const width = (nibbles[0] << 4) | nibbles[1];
  const height = (nibbles[2] << 4) | nibbles[3];
  const expectedCs = (nibbles[4] << 4) | nibbles[5];
  const pixels = new Uint8Array(width * height);
  let pos = 0;
  // Data rows: each row has sync then width pixels
  for (let y = 0; y < height; y++) {
    // skip row sync
    idx += ROW_SYNC_MS;
    for (let x = 0; x < width; x++) {
      if (idx + PIXEL_MS > samples.length) break;
      const slice = samples.slice(idx, idx + PIXEL_MS);
      const avgFreq = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
      pixels[pos++] = levelForFreq(avgFreq);
      idx += PIXEL_MS;
    }
  }
  return { width, height, pixels, checksumOk: checksum(pixels) === expectedCs };
}
