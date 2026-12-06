// dsp.ts - Dedicated DSP module (decoder.hh equivalent for browser)
import { CANDIDATE_FREQS, F0, FSYNC, F1, FVIS, FEOC } from "./audio";

export function goertzel(samples: Float32Array, freq: number, sampleRate: number): number {
  const k = Math.round((samples.length * freq) / sampleRate);
  const w = (2 * Math.PI * k) / samples.length;
  const cw = Math.cos(w), c = 2 * cw;
  let s0 = 0, s1 = 0, s2 = 0;
  for (let i = 0; i < samples.length; i++) {
    s0 = samples[i] + c * s1 - s2;
    s2 = s1; s1 = s0;
  }
  return Math.sqrt(s1 * s1 + s2 * s2 - c * s1 * s2);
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

export function freqToY(freq: number, h: number): number {
  // map 1100..2300 to y
  return h / 2 - ((freq - 1500) / 1000) * (h * 0.42);
}
export { F0, FSYNC, F1, FVIS, FEOC };
