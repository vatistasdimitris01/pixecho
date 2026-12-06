# PixEcho

Picture → sound → picture, live on two phones. Standard SSTV tones, decoded live.

## Use it

1. **Sender phone:** open [https://pixecho-sooty.vercel.app](https://pixecho-sooty.vercel.app) → Sender → upload an image → Play SSTV tones.
2. **Receiver phone:** open the same link → Receiver → Start listening.
3. Hold the phones close, volume up, quiet room. The image draws itself column by column.

Best in a quiet room at arm's length. Loud rooms, cases, or low volume will corrupt bits — press Play again if needed.

## Mode

- **VIS 40 · Robot36** header, leader + EOC, standard SSTV frequencies:
  - 1100 Hz = data 0, 1500 Hz = data 1, 1200 Hz = sync/leader, 1900 Hz = VIS, 2300 Hz = end of transmission.
- **PixEcho-Lite payload:** Robot36 normally carries color (Y/R-Y/B-Y); phones can't hold that through the air at FFT speed, so we send **Y-only monochrome, 16 gray levels, 4 bits/pixel**, ordered **column-major** so the receiver paints a live vertical wipe (first pixels in ~2 seconds).
- After the VIS code the transmitter sends three data bytes — width, height, pixel checksum — as plain SSTV data bits. The receiver is a pure decoder: microphone → changing frequencies → pixels.
- Timing is slowed vs broadcast SSTV (6 ms data bits vs ~0.47 ms) so a phone mic can separate each bit. The tones are standard SSTV; the timescale is phone-safe, so external ham decoders won't decode it without the same slowdown.

## Timing (48×32 frame)

- First column on the receiver: ~2 s after Play.
- Full frame: ~40 s (pixel data ~37 s at 6 ms/bit).

## How it works

- Sender: pixels → 4-bit gray → SSTV data bits on an audio-clocked oscillator (1100/1500 Hz), 1200 Hz sync per column.
- Receiver: mic → Goertzel filters at the five SSTV frequencies → state machine (leader → VIS → header bytes → per-column sync + pixels → EOC) with checksum verification. Orb/levels are driven by real mic energy; the soundwave strip shows the actual received frequency stream.

## Limits (honest)

- Acoustic link only — no network, no pairing codes. ~30–60 cm, quiet room, volume up.
- Not tested iPhone↔Android in person yet (tests: build + encode→decode simulation).
- 16-level monochrome preview, not full color, for phone reliability.

## Develop

```bash
pnpm i
pnpm run build
pnpm dlx tsx test-audio.ts   # SSTV round-trip simulation
```
