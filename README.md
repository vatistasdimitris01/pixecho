# PixEcho

Picture → sound → picture. Two phones. One shows an image. The other draws it live from the tones.

**Live:** https://pixecho-sooty.vercel.app

## How it works

True **SSTV** (Slow Scan Television), mode **VIS 40 = Robot36**, with phone-friendly timing so a phone microphone can separate the bits:

| Tone | Meaning |
|---|---|
| 1100 Hz | data bit 0 |
| 1500 Hz | data bit 1 |
| 1200 Hz | sync (start of every row) + leader |
| 1900 Hz | VIS code (Robot36 = 40) |
| 2300 Hz | end of transmission |

- **Sender** encodes an uploaded image pixel-by-pixel: grayscale, 16 levels (4 bits/pixel), **row-major top→down** — each row is preceded by a 1200 Hz sync, pixels go left→right, rows top→down, so the receiver paints scanlines of a recognizable image right from the first rows.
- After the VIS code, a 6-byte header (payload mode, width 16-bit, height 16-bit, checksum) is sent as SSTV data bits. That header is why arbitrary widths work — see "Original" below.
- **RLE compression:** the payload mode byte picks automatically per image. Flat/simple images (most images with background, shapes, text, sky) compress 10–50×: each row's constant runs become 16-bit tokens (12-bit count + 4-bit level) instead of 4 bits per pixel. Photos with no runs fall back to raw. A simple 96 px image now arrives in ~5 s instead of ~76 s.
- **Receiver** is a pure SSTV decoder: a Web Audio `AnalyserNode` (fftSize 1024) feeds 3 ms windows into a dedicated Goertzel DSP module (`src/dsp.ts`) at the five SSTV frequencies on a **1 ms tick**. The bit clock is **anchored to tone edges** — VIS bits anchor on the final short VIS tone, the header anchors on the end of the VIS, and every row anchors on its sync — so sampling at bit centers never drifts and no rows are skipped. Decoded rows paint live onto a native-resolution offscreen canvas (`ImageData`, blit on every 32 px + every completed row, bright scan edge). The receiver is laid out like Robot36: one full-page scope (the image IS the screen), a thin 64 px soundwave/waterfall strip pinned to the scope's bottom edge with the peak meter on its right edge, and the mic/Save controls float centered on that strip. Save PNG exports at the full decoded resolution.

> **VIS honesty note:** the on-air VIS code is 40, the same label Robot36 uses internally (its scanline order matches ours). The *standard* external Robot36 VIS is 8, and standard Robot36 sends 320×240 color (Y + UV) in ~36 s of analog audio. We send mono with a custom 6-byte header, so PixEcho talks to PixEcho — not to external SSTV decoders.

## Send sizes (measured air time, `test-audio.ts`)

| Size | Width | Simple image (RLE) | Photo (raw) | Notes |
|---|---|---|---|---|
| **S (default)** | 48 px | **~3 s** | ~20 s | fastest, chunky |
| M | 96 px | **~5 s** | ~1.3 min | balanced |
| L | 128 px | **~6 s** | ~2.2 min | sharper |
| Full | 192 px | **~9 s** | ~5 min | sharpest scaled |
| **Original** | native, no resize, no compression, no smoothing | (varies) | ~15 min at 320×240 | exact photo size, 1:1 pixels |

The UI always shows the autoranged estimate for the image you actually picked (`~5 s` vs `~1.3 min` is printed before you press Play), and the first row appears in ~1 s at any size. A smooth-gradient photo at M takes ~51 s (partial run compression).

## Performance

- **Sender playback:** small/medium sends pre-render the whole SSTV signal into a single 22050 Hz `AudioBuffer` and play it once (`BufferSource`) — no per-bit oscillator switching, no playback lag. Large / Original sends stream tones with a 2 s lookahead scheduler, so no giant buffer is ever built.
- **Receiver:** decode runs on refs only (no React state per tick), DSP stays full-rate at 1 ms while canvas/waterfall/meter redraw at ~30 fps, all decode buffers are allocated once and reused, the offscreen holds the image at native 1:1, canvas DPR is capped at 1.5, and audio capture uses `echoCancellation/noiseSuppression/autoGainControl: false` so the tones survive untouched.

## Using it

1. Phones close together (30–60 cm), sender volume up, quiet room.
2. Receiver phone: open the app → Receiver → Start listening. (HTTPS is required for the microphone — the Vercel URL is HTTPS.)
3. Sender phone: Sender → upload image → pick size (default **S**, reaches the other phone in seconds on a simple image) → Play SSTV tones.
4. The image paints live, top→down, on the receiver. Save PNG exports the full decoded resolution.
5. Try S first; go up in size only when you want more detail.

## Limits

- **Monochrome only:** SSTV Y-only here — 16 gray levels. Spatial resolution is untouched in Original mode; color is not supported.
- **Time:** SSTV is slow by nature. Raw air time scales with pixel count (a noisy 320×240 Original is ~15 min); RLE saves simple images, not photos. The app says the honest estimate before you play.
- A real two-phone acoustic test (quiet room, distance/loudness tuning) is still the definitive check — the simulator proves the encode→decode chain, not the air.
- The timing runs at 200 baud (5 ms bits) vs. broadcast Robot36's ~120 baud analog pixels — faster, but the VIS/payload are PixEcho's own, so external ham decoders will not decode this.

## Tech

Vite + React + TypeScript, no backend. `src/audio.ts` (SSTV encoder `buildSSTVSequence*`, RLE mode chooser, ideal-string decoder mirror), `src/dsp.ts` (Goertzel filters, zero-allocation hot path), `src/App.tsx` (sender/receiver UI). Tests: `pnpm dlx tsx test-audio.ts` (all sizes, raw + RLE round-trips, 320×240 Original, estimate-vs-measured parity).

Auto-deploys to Vercel from `main`.
