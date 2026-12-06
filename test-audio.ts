// SSTV encode->decode simulation (run: pnpm dlx tsx test-audio.ts)
import { buildSSTVSequence, decodeSSTVSequence, sequenceDurationMs, visBits, BIT_MS, VIS_BIT_MS, SYNC_MS } from "./src/audio";

function assert(cond: boolean, name: string) {
  if (!cond) { console.error(`FAIL: ${name}`); process.exit(1); }
  console.log(`PASS: ${name}`);
}

const vis = visBits();
assert(vis[0] === 0 && vis[9] === 1, "VIS start/stop bits");
assert(vis.length === 10, "VIS length 10");

for (const [w, h, fill] of [[48, 32, (i: number) => i % 16], [96, 64, (i: number) => (i * 3) % 16], [128, 86, (i: number) => (i * 5) % 16], [192, 128, (i: number) => (i * 7) % 16]] as const) {
  const pixels = new Uint8Array(w * h);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (fill as any)(i);
  const events = buildSSTVSequence(w, h, pixels);
  const total = sequenceDurationMs(events);
  const dec = decodeSSTVSequence(events);
  assert(dec.vis === 40, `VIS=40 Robot36 ${w}x${h} got ${dec.vis}`);
  assert(dec.width === w && dec.height === h, `dims ${w}x${h} got ${dec.width}x${dec.height}`);
  assert(dec.checksumOk, `checksum ${w}x${h}`);
  let equal = true;
  for (let i = 0; i < pixels.length; i++) if (dec.pixels[i] !== pixels[i]) { equal = false; console.log(`  mismatch at ${i}: got ${dec.pixels[i]} want ${pixels[i]}`); break; }
  assert(equal, `pixels equal ${w}x${h}`);
  // freq checks: only standard tones, sync present
  const freqs = new Set(events.map((e) => e.freq));
  for (const f of freqs) assert([1100, 1200, 1500, 1900, 2300].includes(f), `standard freq ${f}`);
  assert(events.some((e) => e.freq === 1200), "has 1200Hz sync");
  const visDur = events.filter((e) => e.durationMs === VIS_BIT_MS).length;
  assert(visDur === 10, `10 VIS bits @120ms (got ${visDur})`);
  console.log(`  ${w}x${h}: ${(total / 1000).toFixed(1)}s total · ${(BIT_MS * 4 * w * h / 1000).toFixed(1)}s pixel data · first column ~${((VIS_BIT_MS * 10 + BIT_MS * 24 + SYNC_MS) / 1000).toFixed(2)}s`);
}
console.log("All SSTV simulations passed.");

// Original-mode proof: width >255 (5-byte W16BE/H16BE header must not truncate)
{
  const w = 320, h = 240;
  const pixels = new Uint8Array(w * h);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 11) % 16;
  const events = buildSSTVSequence(w, h, pixels);
  const dec = decodeSSTVSequence(events);
  assert(dec.vis === 40, "VIS=40 Robot36 320x240");
  assert(dec.width === w && dec.height === h, `320x240 dims (no 1-byte truncation) got ${dec.width}x${dec.height}`);
  assert(dec.checksumOk, "checksum 320x240");
  let equal = true;
  for (let i = 0; i < pixels.length; i++) if (dec.pixels[i] !== pixels[i]) { equal = false; break; }
  assert(equal, "pixels equal 320x240 (row-major)");
  const total = sequenceDurationMs(events);
  console.log(`  320x240 Original: ${(total / 1000).toFixed(1)}s total air time`);
}
console.log("Original-mode 320x240 round-trip passed.");
