// SSTV encode->decode simulation (run: pnpm dlx tsx test-audio.ts)
// Verifies: VIS/header/dims/pixels/checksum round-trip at 3ms bits, mode auto-choice
// (raw vs RLE), and measured air-time per size vs the time the UI will show.
import {
  buildSSTVSequence, decodeSSTVSequence, sequenceDurationMs, visBits,
  BIT_MS, VIS_BIT_MS, SYNC_MS, MODE_RAW, MODE_RLE, chooseMode,
  estimateSSTVms, formatDuration,
} from "./src/audio";

function assert(cond: boolean, name: string) {
  if (!cond) { console.error(`FAIL: ${name}`); process.exit(1); }
  console.log(`PASS: ${name}`);
}

const vis = visBits();
assert(vis[0] === 0 && vis[9] === 1, "VIS start/stop bits");
assert(vis.length === 10, "VIS length 10");

function roundTrip(w: number, h: number, pixels: Uint8Array, label: string, expectMode?: number) {
  const events = buildSSTVSequence(w, h, pixels);
  const total = sequenceDurationMs(events);
  const dec = decodeSSTVSequence(events);
  assert(dec.vis === 40, `VIS=40 Robot36 ${label} got ${dec.vis}`);
  assert(dec.width === w && dec.height === h, `dims ${label} got ${dec.width}x${dec.height}`);
  assert(dec.checksumOk, `checksum ${label}`);
  let equal = true;
  for (let i = 0; i < pixels.length; i++) if (dec.pixels[i] !== pixels[i]) { equal = false; console.log(`  mismatch at ${i}: got ${dec.pixels[i]} want ${pixels[i]}`); break; }
  assert(equal, `pixels equal ${label}`);
  const freqs = new Set(events.map((e) => e.freq));
  for (const f of freqs) assert([1100, 1200, 1500, 1900, 2300].includes(f), `standard freq ${f} (${label})`);
  assert(events.some((e) => e.freq === 1200), "has 1200Hz sync");
  const visDur = events.filter((e) => e.durationMs === VIS_BIT_MS).length;
  assert(visDur === 10, `10 VIS bits @${VIS_BIT_MS}ms (got ${visDur})`);
  // estimate shown in UI must match measured air time
  const chosen = chooseMode(w, h, pixels);
  const est = estimateSSTVms(w, h, chosen.mode, chosen.rle.totalBits);
  assert(Math.abs(est - total) < 1, `estimate==measured ${label} (est ${est} vs ${total})`);
  if (expectMode !== undefined) assert(dec.mode === expectMode, `mode ${label}: expected ${expectMode}, got ${dec.mode}`);
  console.log(`  ${label}: mode=${dec.mode === MODE_RLE ? "RLE" : "raw"} · ${(total / 1000).toFixed(1)}s air · UI shows ${formatDuration(total)}`);
  return total;
}

// --- noise-like patterns: no runs → raw 4 bits/pixel ---
for (const [w, h, fill] of [[48, 32, (i: number) => i % 16], [96, 64, (i: number) => (i * 3) % 16], [128, 86, (i: number) => (i * 5) % 16], [192, 128, (i: number) => (i * 7) % 16]] as const) {
  const pixels = new Uint8Array(w * h);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (fill as any)(i);
  roundTrip(w, h, pixels, `${w}x${h} noise`, MODE_RAW);
}

// --- flat banded patterns: long runs → RLE, "simple image" in seconds ---
for (const [w, h] of [[48, 32], [96, 64], [128, 86], [192, 128]] as const) {
  const pixels = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pixels[y * w + x] = (Math.floor(y / (h / 4)) * 4) & 15; // 4 horizontal bands
  roundTrip(w, h, pixels, `${w}x${h} bands`, MODE_RLE);
}

// --- photo-ish gradient with short runs still compresses a little ---
{
  const w = 96, h = 64;
  const pixels = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pixels[y * w + x] = Math.round((x / w) * 15) & 15; // smooth horizontal gradient, runs ~6px
  roundTrip(w, h, pixels, `${w}x${h} gradient`);
}

// --- Original-mode proof: width >255 (W16BE/H16BE header must not truncate) ---
{
  const w = 320, h = 240;
  const pixels = new Uint8Array(w * h);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 11) % 16;
  roundTrip(w, h, pixels, "320x240 Original (noise)", MODE_RAW);
}
{
  const w = 320, h = 240;
  const pixels = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pixels[y * w + x] = (y % 2 === 0) ? 2 : 13; // striped, RLE-friendly
  roundTrip(w, h, pixels, "320x240 Original (stripes)", MODE_RLE);
}
console.log("All SSTV simulations passed.");
