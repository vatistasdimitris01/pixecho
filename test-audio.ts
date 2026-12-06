// Decode simulation for header + pixels (run: pnpm dlx tsx test-audio.ts)
import { buildToneSequence, decodeSequence, parseHeaderNibbles, headerNibblesFor } from "./src/audio";

function assert(cond: boolean, name: string) {
  if (!cond) {
    console.error(`FAIL: ${name}`);
    process.exit(1);
  }
  console.log(`PASS: ${name}`);
}

// Header parsing guards
assert(parseHeaderNibbles([2, 0, 0, 16]) === null, "parseHeader rejects non-int/short");
assert(parseHeaderNibbles([0, 0, 0, 0, 0, 0]) === null, "parseHeader rejects 0x0");
assert(parseHeaderNibbles([99, 0, 0, 1, 0, 0]) === null, "parseHeader rejects out-of-range nibble");
{
  const px = new Uint8Array(32 * 32).fill(7);
  const hn = headerNibblesFor(32, 32, px);
  const p = parseHeaderNibbles(hn);
  assert(p !== null && p.width === 32 && p.height === 32, `parseHeader round-trip 32x32 (${JSON.stringify(p)})`);
}

// End-to-end decode simulation
for (const [w, h, fill] of [[32, 32, (i: number) => i % 16], [32, 20, (i: number) => (i * 7) % 16]] as const) {
  const pixels = new Uint8Array(w * h);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (fill as any)(i);
  const events = buildToneSequence(w, h, pixels);
  const totalMs = events.reduce((a, b) => a + b.durationMs, 0);
  const dec = decodeSequence(events);
  assert(dec.header !== null, `header decoded ${w}x${h}`);
  assert(dec.width === w && dec.height === h, `dims ${w}x${h} got ${dec.width}x${dec.height}`);
  assert(dec.checksumOk, `checksum ${w}x${h}`);
  let equal = true;
  for (let i = 0; i < pixels.length; i++) if (dec.pixels[i] !== pixels[i]) { equal = false; break; }
  assert(equal, `pixels equal ${w}x${h}`);
  console.log(`  ${w}x${h}: ${totalMs}ms tones, ${(totalMs / 1000).toFixed(2)}s`);
}
console.log("All header + decode simulations passed.");
