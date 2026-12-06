# PixEcho

Picture → sound → picture, live on two phones. Standard SSTV tones, decoded live.

## Use it

1. **Sender phone:** open [https://pixecho-sooty.vercel.app](https://pixecho-sooty.vercel.app) → Sender → upload an image → pick a SEND SIZE (S / M / L / Full, default M) → Play SSTV tones.
2. **Receiver phone:** open the same link → Receiver → Start listening.
3. Hold the phones close, volume up, quiet room. The image draws itself column by column.

Best in a quiet room at arm's length. Loud rooms, cases, or low volume will corrupt bits — press Play again if needed.

## Receiver idle view — why it was black before

The old receiver sat idle with an empty black orb, a solid black soundwave card and a solid black image box — nothing labeled, so it looked dead/broken before you even pressed Start. Now:

- Orb breathes gently while idle (resting pulse — no fake mic data), then becomes a live sound-level ring once listening. Levels stay flat/empty until the mic actually runs.
- One clean stack only: orb, honest levels, received image (single "Waiting for tones…"), compact incoming soundwave. No clutter labels, no fake bars.

## Size options (not just tiny 48×32)

Sender has four widths; height follows the image aspect ratio, capped at 192px:

| Size | Width | Typical time* | Use |
|------|-------|----------------|-----|
| S | 48px | ~40s at 48×32 | fastest, rough preview |
| M | 96px | ~150s at 96×64 | default balance |
| L | 128px | ~268s at 128×86 | sharper, slower |
| Full | 192px | ~594s at 192×128 | sharpest, very slow |

*Measured in the encode→decode simulation (`test-audio.ts`). Exact time shows in the Sender UI for your image: `~Ns to send · first pixels in ~2s`. First column is ~1.3s at every size — the deadline is the full frame, not the start.

Why so slow? SSTV here is phone-slowed: 6 ms per data bit (vs ~0.47 ms in ham radio) so a phone mic FFT can separate 1100/1200/1500 Hz. Physics, not a bug: more pixels = more bits = more seconds. Full photo resolution (4000px) would take hours over air — the caps keep it usable.

## Mode

- **VIS 40 · Robot36** header, leader + EOC, standard SSTV frequencies:
  - 1100 Hz = data 0, 1500 Hz = data 1, 1200 Hz = sync/leader, 1900 Hz = VIS, 2300 Hz = end of transmission.
- **PixEcho-Lite payload:** Robot36 normally carries color (Y/R-Y/B-Y); phones can't hold that through the air at FFT speed, so we send **Y-only monochrome, 16 gray levels, 4 bits/pixel**, ordered **column-major** so the receiver paints a live vertical wipe (first pixels in ~2 seconds).
- After the VIS code the transmitter sends three data bytes — width, height, pixel checksum — as plain SSTV data bits. The receiver is a pure decoder: microphone → changing frequencies → pixels.
- Timing is slowed vs broadcast SSTV (6 ms data bits vs ~0.47 ms) so a phone mic can separate each bit. The tones are standard SSTV; the timescale is phone-safe, so external ham decoders won't decode it without the same slowdown.

## Timing

- First column on the receiver: ~1.3–2 s after Play (any size).
- Full frame: see table above; the UI shows the exact estimate for your uploaded image.

## How it works

- Sender: pixels → 4-bit gray → SSTV data bits on an audio-clocked oscillator (1100/1500 Hz), 1200 Hz sync per column.
- Receiver: mic → Goertzel filters at the five SSTV frequencies → state machine (leader → VIS → header bytes → per-column sync + pixels → EOC) with checksum verification. Orb/levels are driven by real mic energy; the soundwave strip shows the actual received frequency stream.

## Limits (honest)

- Acoustic link only — no network, no pairing codes. ~30–60 cm, quiet room, volume up.
- Not tested iPhone↔Android in person yet (tests: build + encode→decode simulation for 48×32, 96×64, 128×86, 192×128).
- 16-level monochrome preview, not full color, for phone reliability.
- High sizes are slow by design — pick S for a quick test, M/L/Full when you want a clearer picture and can wait.

## Develop

```bash
pnpm i
pnpm run build
pnpm dlx tsx test-audio.ts   # SSTV round-trip simulation
```
