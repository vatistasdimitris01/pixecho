// Signal-level DSP check (run: pnpm dlx tsx test-dsp.ts)
// The event-level test-audio.ts never touches the DSP. This one does:
//  1. pure tones at each SSTV frequency through the live 6ms Goertzel window
//     (the 1100-vs-1200 sync separation is the hard case),
//  2. random data bits with edge jitter + noise + speaker-ish lowpass,
//     per-bit accuracy of the live sliding window. The live decoder samples
//     the dominant at detected_edge + BIT/2; with a trailing window that is
//     bit_center + group_delay, so each bit is voted from dominants at
//     bit_center +/- a small margin AROUND the delayed instant.
// Old 3ms/3ms-window config is scored the same way for comparison.
import { dominantInto } from "./src/dsp";
import { CANDIDATE_FREQS, F0, FSYNC, F1, FVIS, FEOC } from "./src/audio";

const SR = 48000;
let failures = 0;
function assert(cond: boolean, name: string) {
  if (!cond) { failures++; console.error(`FAIL: ${name}`); }
  else console.log(`PASS: ${name}`);
}

function domOf(samples: Float32Array): number {
  const hist = new Float32Array(512);
  hist.set(samples);
  return dominantInto(hist, SR, new Float32Array(5));
}

// 1. Pure-tone discrimination at the live 6ms window (288 samples @48k)
for (const f of CANDIDATE_FREQS) {
  for (let trial = 0; trial < 20; trial++) {
    const phase = Math.random() * Math.PI * 2;
    const s = new Float32Array(288);
    for (let i = 0; i < 288; i++) s[i] = Math.sin((2 * Math.PI * f * i) / SR + phase) + (Math.random() * 2 - 1) * 0.15;
    const got = domOf(s);
    assert(got === f, `pure ${f} Hz -> ${got} (trial ${trial})`);
  }
}
console.log("Pure-tone discrimination done (1100 vs 1200 is the hard case).");

// 2. Bit accuracy: sliding window, 1ms ticks. Each bit is voted from dominants
//    around its delayed sampling instant (bit center + window/2 group delay),
//    mirroring the decoder's edge-anchored sampling.
function bitAccuracy(bitMs: number, windowMs: number, trials: number): number {
  const win = Math.round((windowMs / 1000) * SR);
  const delayMs = windowMs / 2;
  let total = 0, correct = 0;
  for (let t = 0; t < trials; t++) {
    const nBits = 200;
    const totalMs = nBits * bitMs;
    const n = Math.round((totalMs / 1000) * SR);
    const sig = new Float32Array(n);
    // jittered bit boundaries (±0.5ms), phase-continuous tones
    const bounds: number[] = [0];
    for (let k = 1; k <= nBits; k++) bounds.push(k * bitMs + (Math.random() * 2 - 1) * 0.5);
    const bits: number[] = [];
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const tMs = (i / SR) * 1000;
      let k = 0;
      while (k < nBits && tMs >= bounds[k + 1]) k++;
      if (bits[k] === undefined) bits[k] = Math.random() < 0.5 ? 0 : 1;
      const f = bits[k] ? F1 : F0;
      phase += (2 * Math.PI * f) / SR;
      sig[i] = Math.sin(phase) + (Math.random() * 2 - 1) * 0.35; // noise
    }
    // speaker-ish 3-tap lowpass
    const sm = new Float32Array(n);
    for (let i = 1; i < n - 1; i++) sm[i] = (sig[i - 1] + sig[i] + sig[i + 1]) / 3;
    // slide window every 1ms, dominant per tick
    const hist = new Float32Array(512);
    const mags = new Float32Array(5);
    const domAt = new Map<number, number>();
    for (let tickMs = 3; tickMs < totalMs - 3; tickMs += 1) {
      const end = Math.round((tickMs / 1000) * SR);
      const start = Math.max(0, end - win);
      hist.fill(0);
      hist.set(sm.subarray(start, end));
      domAt.set(tickMs, dominantInto(hist, SR, mags));
    }
    // vote each bit at its delayed sampling instant (center + group delay ±1ms)
    for (let k = 0; k < nBits && k < bits.length; k++) {
      const c = k * bitMs + bitMs / 2 + delayMs;
      let votes = 0, counts = 0;
      for (let t = Math.round(c) - 1; t <= Math.round(c) + 1; t++) {
        const d = domAt.get(t);
        if (d === undefined) continue;
        votes += d === F1 ? 1 : 0;
        counts++;
      }
      if (!counts) continue;
      const dec = votes / counts > 0.5 ? 1 : 0;
      total++;
      if (dec === bits[k]) correct++;
    }
  }
  return total ? correct / total : 0;
}

const newAcc = bitAccuracy(5, 6, 8);
console.log(`NEW config (5ms bits / 6ms window): per-bit accuracy ${(newAcc * 100).toFixed(1)}%`);
assert(newAcc > 0.95, `new-config per-bit accuracy >95% (got ${(newAcc * 100).toFixed(1)}%)`);

const oldAcc = bitAccuracy(3, 3, 8);
console.log(`OLD config (3ms bits / 3ms window): per-bit accuracy ${(oldAcc * 100).toFixed(1)}% (context only)`);

// 3. Sync discrimination in context: 10ms of 1200 Hz between 1100 runs,
//    dominant at the delayed sync center must be FSYNC.
{
  let ok = 0, trials = 0;
  for (let t = 0; t < 30; t++) {
    const totalMs = 40;
    const n = Math.round((totalMs / 1000) * SR);
    const sig = new Float32Array(n);
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const tMs = (i / SR) * 1000;
      const f = tMs >= 15 && tMs < 25 ? FSYNC : F0;
      phase += (2 * Math.PI * f) / SR;
      sig[i] = Math.sin(phase) + (Math.random() * 2 - 1) * 0.3;
    }
    const hist = new Float32Array(512);
    const end = Math.round((23 / 1000) * SR);
    hist.set(sig.subarray(end - 288, end));
    trials++;
    if (dominantInto(hist, SR, new Float32Array(5)) === FSYNC) ok++;
  }
  console.log(`Sync (1200 Hz, 10ms) at delayed center: ${ok}/${trials} correct`);
  assert(ok / trials > 0.9, `sync discrimination >90% (got ${ok}/${trials})`);
}

if (failures) { console.error(`${failures} DSP check(s) failed`); process.exit(1); }
console.log("All DSP checks passed.");
