# PixEcho

Picture → sound → picture. Two phones. One shows an image. The other draws it live from the tones.

**Live:** https://pixecho-sooty.vercel.app

## How it works

True **SSTV** (Slow Scan Television), mode **VIS 40 = Robot36**, with phone-slowed timing so a phone microphone can separate the bits:

| Tone | Meaning |
|---|---|
| 1100 Hz | data bit 0 |
| 1500 Hz | data bit 1 |
| 1200 Hz | sync (start of every row) + leader |
| 1900 Hz | VIS code (Robot36 = 40) |
| 2300 Hz | end of transmission |

- **Sender** encodes an uploaded image pixel-by-pixel: grayscale, 16 levels (4 bits/pixel), **row-major top→down** — each row is preceded by a 1200 Hz sync, pixels go left→right, rows top→down, so the receiver paints scanlines of a recognizable image right from the first rows.
- After the VIS code, a 5-byte header (width 16-bit, height 16-bit, checksum) is sent as SSTV data bits. That header is why arbitrary widths work — see "Original" below.
- **Receiver** is a pure SSTV decoder: a Web Audio `AnalyserNode` (fftSize 1024) feeds 6 ms windows into a dedicated Goertzel DSP module (`src/dsp.ts`) at the five SSTV frequencies, the VIS code is verified, the header is read, and decoded rows paint live onto a native-resolution offscreen canvas (`ImageData`, blit on every 32 px + every completed row, bright scan edge), plus a 64 px waterfall strip and a peak meter. Save PNG exports at the full decoded resolution.

## Send sizes

| Size | Width | Typical time* | Notes |
|---|---|---|---|
| S | 48 px | ~40 s | fastest |
| M (default) | 96 px | ~2.5 min | balanced |
| L | 128 px | ~4.5 min | sharper |
| Full | 192 px | ~10 min | sharpest scaled |
| **Original** | native, no resize, no compression, no smoothing | honest live estimate in the UI (a 320×240 photo ≈ 31 min) | exact photo size, 1:1 pixels |

*Measured in the round-trip simulator (`test-audio.ts`); first row appears in ~2 s at any size.

## Performance

- **Sender playback:** small/medium sends pre-render the whole SSTV signal into a single 22050 Hz `AudioBuffer` and play it once (`BufferSource`) — no per-bit oscillator switching, no playback lag. Large / Original sends stream tones with a 2 s lookahead scheduler, so no giant buffer is ever built.
- **Receiver:** decode runs on refs only (no React state per tick), DSP stays full-rate at 4 ms while canvas/waterfall/meter redraw at ~30 fps, all decode buffers are allocated once and reused, the offscreen holds the image at native 1:1, and canvas DPR is capped at 1.5. The scope fills the full phone screen (100dvh, portrait-first) with zero borders; when idle it shows a subtle CSS scanline sweep and "Listening…".

## Using it

1. Phones close together (30–60 cm), sender volume up, quiet room.
2. Receiver phone: open the app → Receiver → Start listening. (HTTPS is required for the microphone — the Vercel URL is HTTPS.)
3. Sender phone: Sender → upload image → pick size → Play SSTV tones.
4. The image paints live, top→down, on the receiver. Save PNG exports the full decoded resolution.
5. Test small (S, ~40 s) first, then M.

## Limits

- **Monochrome only:** SSTV Y-only here — 16 gray levels. Spatial resolution is untouched in Original mode; color is not supported.
- **Time:** SSTV is slow by nature. Air time scales with pixel count; Original on a big photo means many minutes. The app says the estimate before you play.
- A real two-phone acoustic test (quiet room, distance/loudness tuning) is still the definitive check — the simulator proves the encode→decode chain, not the air.
- The timing is slowed vs. broadcast SSTV so phone FFTs can separate bits; external ham decoders expect broadcast timing and will not decode this directly.

## Tech

Vite + React + TypeScript, no backend. `src/audio.ts` (SSTV encoder + ideal-string decoder mirror), `src/dsp.ts` (Goertzel filters, zero-allocation hot path), `src/App.tsx` (sender/receiver UI). Tests: `pnpm dlx tsx test-audio.ts` (all sizes + 320×240 Original round-trip), `test-noisy.ts`.

Auto-deploys to Vercel from `main`.
