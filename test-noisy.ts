// Realistic noise model: sender exact, receiver 8ms lag + freq jitter + flicker.
// Receiver uses middle-window voting (slice 1,-1). Full-vote is shown to fail (root cause).
// Run: pnpm dlx -y tsx test-noisy.ts
import { buildToneSequence, decodeSequence, levelForFreq, CANDIDATE_FREQS, SYNC_FREQ, PIXEL_MS } from "./src/audio";

function assert(cond: boolean, name: string) {
  if (!cond) { console.error(`FAIL: ${name}`); process.exit(1); }
  console.log(`PASS: ${name}`);
}
let seed = 98765;
function rnd() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }

// Freq jitter ±20Hz, exact durations
{
  const w = 32, h = 32;
  const pixels = new Uint8Array(w * h);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 5 + (i % 7)) % 16;
  const events = buildToneSequence(w, h, pixels);
  const jittered = events.map(e => ({ freq: Math.round(e.freq + (rnd() - 0.5) * 40), durationMs: e.durationMs }));
  const dec = decodeSequence(jittered);
  let equal = 0;
  for (let i = 0; i < pixels.length; i++) if (dec.pixels[i] === pixels[i]) equal++;
  console.log(`  freq jitter header=${JSON.stringify(dec.header)} ok=${dec.checksumOk} exact=${equal}/${pixels.length}`);
  assert(dec.header !== null && dec.width === w && dec.height === h, "freq jitter header passes");
  assert(equal === pixels.length, "freq jitter pixels 100%");
}

// Middle voting with 8ms lag + 1 flicker (mirrors receiver mostCommon)
{
  const w = 32, h = 20;
  const pixels = new Uint8Array(w * h);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 7) % 16;
  const events = buildToneSequence(w, h, pixels);
  const slotCands: number[] = events.map(e => CANDIDATE_FREQS.findIndex(f => f === e.freq));
  const voteMiddle = (cand: number, prevCand: number): number => {
    const votes = [prevCand, prevCand, cand, cand, cand];
    votes[4] = Math.max(0, Math.min(16, cand + 1));
    const core = votes.slice(1, votes.length - 1);
    const counts = new Map<number, number>();
    let best = cand, bestC = 0;
    for (const v of core) { const c = (counts.get(v) || 0) + 1; counts.set(v, c); if (c > bestC) { bestC = c; best = v; } }
    return best;
  };
  const decoded: number[] = slotCands.map((cand, i) => voteMiddle(cand, slotCands[Math.max(0, i - 1)]));
  const nibbles = decoded.slice(1, 7);
  const width = (nibbles[0] << 4) | nibbles[1];
  const height = (nibbles[2] << 4) | nibbles[3];
  console.log(`  middle-vote header=${JSON.stringify(nibbles)} => ${width}x${height}`);
  assert(width === w && height === h, "middle-vote header dims correct with 8ms lag + flicker");
  const dataSlots = decoded.slice(7);
  let correct = 0;
  for (let i = 0; i < w * h; i++) if (dataSlots[i] === pixels[i]) correct++;
  console.log(`  middle-vote pixels ${correct}/${w * h}`);
  assert(correct === w * h, "middle-vote pixels 100% with 8ms lag + flicker");
}

// Full-vote would fail header (documents v2 root cause: first nibble seen as sync)
{
  const events = buildToneSequence(32, 20, new Uint8Array(640).fill(3));
  const slotCands = events.map(e => CANDIDATE_FREQS.findIndex(f => f === e.freq));
  const voteFull = (cand: number, prevCand: number): number => {
    const votes = [prevCand, prevCand, cand, cand, cand];
    votes[4] = Math.max(0, Math.min(16, cand + 1));
    const counts = new Map<number, number>();
    let best = cand, bestC = 0;
    for (const v of votes) { const c = (counts.get(v) || 0) + 1; counts.set(v, c); if (c > bestC) { bestC = c; best = v; } }
    return best;
  };
  const decoded = slotCands.map((cand, i) => voteFull(cand, slotCands[Math.max(0, i - 1)]));
  console.log(`  full-vote first header slot (sync=16, H1 expected 2) got ${decoded[1]} — middle-vote is required`);
  assert(decoded[1] === 16, "full-vote misreads first header nibble as sync (v2 bug reproduced)");
}
void levelForFreq; void SYNC_FREQ; void PIXEL_MS;
console.log("All realistic noise/voting simulations passed.");
