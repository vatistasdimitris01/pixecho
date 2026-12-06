# PixEcho

Picture → sound → picture. Live on two phones.

- Sender uploads an image. It is downscaled to **32px wide, grayscale, 16 levels** and played as 8ms tones (550–1800 Hz). A 2600 Hz sync tone starts and separates each row.
- Receiver opens the app, taps **Start listening**, and the image draws **live, pixel by pixel** as the tones arrive. No waiting, no buffering.

## Two-phone flow

1. Open PixEcho on both phones (HTTPS needed for microphone).
2. Phone A → **Sender** → Add image → **Play sound**.
3. Phone B → **Receiver** → **Start listening** → hold phones face-to-face, quiet place, volume up.
4. Image appears while the sound plays. Typical 32×32 = ~5–8 seconds at 8ms/pixel.

## Why 32px?

Sound is slow and noisy. 32px trades detail for speed and reliability. Bigger images would be slower and more error-prone between a speaker and a mic. This is intentional for live feel over final detail.

## Limits, honestly

- Background noise, distance, phone volume, and cheap speakers cause pixel errors. Quiet, close, still = cleaner.
- Grayscale only, 16 levels.
- iOS Safari may need a tap to unlock audio; microphone requires HTTPS and permission.
- No server, no auth. Mic is only requested when you tap Start listening.

## Tech

Vite + React + TypeScript. WebAudio oscillators (sender), getUserMedia + Analyser FFT peak decoding (receiver), progressive canvas drawing. Vercel-ready static site.

## Run locally

```bash
pnpm install
pnpm dev
pnpm build
```

## Live

Production (Vercel): https://pixecho-sooty.vercel.app
