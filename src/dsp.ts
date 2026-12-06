// dsp.ts - Dedicated DSP module (decoder.hh equivalent for browser)
// Goertzel filters at the five SSTV frequencies. Zero-allocation paths are used
// in the live tick (dominantInto); the allocating dominant() is kept for tests.
import { CANDIDATE_FREQS, F0, FSYNC, F1, FVIS, FEOC } from "./audio";

export function goertzel(samples: Float32Array, freq: number, sampleRate: number): number {
  // Exact-frequency Goertzel (no FFT-bin rounding) so nearby SSTV tones
  // (1100 vs 1200 Hz) stay separable on short windows.
  const w = (2 * Math.PI * freq) / sampleRate;
  const cw = Math.cos(w), c = 2 * cw;
  let s0 = 0, s1 = 0, s2 = 0;
  for (let i = 0; i < samples.length; i++) {
    s0 = samples[i] + c * s1 - s2;
    s2 = s1; s1 = s0;
  }
  const power = s1 * s1 + s2 * s2 - c * s1 * s2;
  return power > 0 ? Math.sqrt(power) : 0;
}

export function rmsLevel(samples: Float32Array): number {
  let s = 0;
  for (let i = 0; i < samples.length; i++) s += samples[i] * samples[i];
  return Math.sqrt(s / samples.length);
}

export function dominant(samples: Float32Array, sampleRate: number) {
  const mags = CANDIDATE_FREQS.map((f) => goertzel(samples, f, sampleRate));
  let idx = 0, best = -1;
  for (let i = 0; i < mags.length; i++) if (mags[i] > best) { best = mags[i]; idx = i; }
  return { freq: CANDIDATE_FREQS[idx], mags, best };
}

// Zero-allocation: writes 5 magnitudes into `mags`, returns dominant frequency.
export function dominantInto(samples: Float32Array, sampleRate: number, mags: Float32Array): number {
  let best = -1, bestFreq = CANDIDATE_FREQS[0];
  for (let i = 0; i < CANDIDATE_FREQS.length; i++) {
    const m = goertzel(samples, CANDIDATE_FREQS[i], sampleRate);
    mags[i] = m;
    if (m > best) { best = m; bestFreq = CANDIDATE_FREQS[i]; }
  }
  return bestFreq;
}

export function freqToY(freq: number, h: number): number {
  // Map 1100 (bottom) .. 2300 (top) across the full strip height.
  const t = (freq - 1100) / 1200;
  return h - 2 - t * (h - 4);
}
export { F0, FSYNC, F1, FVIS, FEOC };
