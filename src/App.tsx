import { useCallback, useEffect, useRef, useState } from "react";
import "./App.css";
import {
  BIT_MS, VIS_BIT_MS, CANDIDATE_FREQS,
  FSYNC, F1, FVIS, FEOC, type ResId,
  DEFAULT_WIDTH, MAX_WIDTH, BITS_PER_PIXEL, RESOLUTIONS,
  buildSSTVSequence, sequenceDurationMs, checksum, estimateSSTVms,
} from "./audio";

type Screen = "start" | "send" | "listen";
type Status = "idle" | "listening" | "leader" | "vis" | "header" | "data" | "playing" | "done" | "error";

function newAudioContext(): AudioContext {
  return new (window.AudioContext || (window as any).webkitAudioContext)();
}

const ArrowUpIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>
);
const SignalIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/><path d="M7.5 7.5a6.4 6.4 0 0 0 0 9M16.5 7.5a6.4 6.4 0 0 1 0 9M4.8 4.8a10.2 10.2 0 0 0 0 14.4M19.2 4.8a10.2 10.2 0 0 1 0 14.4"/></svg>
);
const PlayIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>
);
const StopIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>
);
const ArrowRightIcon = () => (
  <svg className="arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
);

// ---- Goertzel magnitude for one exact frequency over a sample window ----
function goertzel(samples: Float32Array, freq: number, sampleRate: number): number {
  const k = Math.round((samples.length * freq) / sampleRate);
  const w = (2 * Math.PI * k) / samples.length;
  const cw = Math.cos(w), c = 2 * cw;
  let s0 = 0, s1 = 0, s2 = 0;
  for (let i = 0; i < samples.length; i++) {
    s0 = samples[i] + c * s1 - s2;
    s2 = s1; s1 = s0;
  }
  return Math.sqrt(s1 * s1 + s2 * s2 - c * s1 * s2);
}

export default function App() {
  const [screen, setScreen] = useState<Screen>("start");
  const [status, setStatus] = useState<Status>("idle");
  const [statusText, setStatusText] = useState("Choose Sender or Receiver.");
  const [imgURL, setImgURL] = useState("");
  void imgURL;
  const [pixels, setPixels] = useState<{ width: number; height: number; data: Uint8Array } | null>(null);
  const [progress, setProgress] = useState(0);
  const [elapsed, setElapsed] = useState("");
  const [rxLabel, setRxLabel] = useState("");
  const [resId, setResId] = useState<ResId>("medium");
  const [srcImg, setSrcImg] = useState<HTMLImageElement | null>(null);
  const [rxHasImage, setRxHasImage] = useState(false);
  const [rxHasWave, setRxHasWave] = useState(false);

  const sendCtxRef = useRef<AudioContext | null>(null);
  const sendNodesRef = useRef<{ osc: OscillatorNode; gain: GainNode } | null>(null);
  const sendTimerRef = useRef<number | null>(null);
  const sendStartRef = useRef(0);
  const sendTotalRef = useRef(0);

  const listenCtxRef = useRef<AudioContext | null>(null);
  const listenStreamRef = useRef<MediaStream | null>(null);
  const listenAnalyserRef = useRef<AnalyserNode | null>(null);
  const listenTimerRef = useRef<number | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const orbRef = useRef<HTMLCanvasElement | null>(null);
  const levelsRef = useRef<HTMLCanvasElement | null>(null);
  const waveRef = useRef<HTMLCanvasElement | null>(null);
  const listenGenRef = useRef(0);
  const listeningRef = useRef(false);
  const levelSmoothRef = useRef(0);
  const waveHistoryRef = useRef<number[]>([]);
  // received image buffer
  const rxRef = useRef<{ w: number; h: number; data: Uint8Array; cs: number; col: number; row: number }>({ w: 0, h: 0, data: new Uint8Array(0), cs: 0, col: 0, row: 0 });

  // Decoder state machine (shared between interval ticks)
  const decRef = useRef({
    state: "waiting" as "waiting" | "leader" | "vis" | "header" | "data" | "finished",
    stateStart: 0,
    lastDominant: 0,
    runStart: 0,
    visBits: [] as number[],
    nextSampleAt: 0,
    headerBits: [] as number[],
    headerBytes: [] as number[],
    curByte: 0, curByteBits: 0,
    curPixel: 0, curPixelBits: 0,
    firstPixelsAt: 0,
  });

  // ---------- shared drawing ----------
  const drawGray = useCallback((canvas: HTMLCanvasElement | null, w: number, h: number, data: Uint8Array, limit?: number) => {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const W = canvas.width, H = canvas.height;
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
    if (!w || !h) return;
    const cellW = W / w, cellH = H / h;
    const n = limit ?? data.length;
    for (let i = 0; i < n && i < data.length; i++) {
      const x = i % w, y = Math.floor(i / w);
      const v = Math.round((data[i] / 15) * 255);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(x * cellW, y * cellH, Math.ceil(cellW), Math.ceil(cellH));
    }
  }, []);

  // Draw one column of received pixels (live column wipe)
  const drawColumn = useCallback((canvas: HTMLCanvasElement | null) => {
    const rx = rxRef.current;
    if (!canvas || !rx.w) return;
    drawGray(canvas, rx.w, rx.h, rx.data);
  }, [drawGray]);

  // ---------- sender ----------
  const stopSend = useCallback(() => {
    if (sendTimerRef.current) { clearInterval(sendTimerRef.current); sendTimerRef.current = null; }
    try { sendNodesRef.current?.osc.stop(); } catch { /* already stopped */ }
    try { void sendNodesRef.current?.gain.gain.setTargetAtTime(0, sendCtxRef.current?.currentTime ?? 0, 0.01); } catch { /* noop */ }
    sendNodesRef.current = null;
    setStatus((s) => (s === "playing" ? "idle" : s));
    setStatusText("Stopped.");
  }, []);

  const playSend = useCallback(() => {
    if (!pixels) return;
    stopSend();
    const ctx = sendCtxRef.current ?? newAudioContext();
    sendCtxRef.current = ctx;
    void ctx.resume().catch(() => undefined);
    const events = buildSSTVSequence(pixels.width, pixels.height, pixels.data);
    const total = sequenceDurationMs(events);
    sendTotalRef.current = total;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0;
    osc.type = "sine";
    osc.frequency.value = events[0]?.freq ?? 1900;
    osc.connect(gain); gain.connect(ctx.destination);
    const t0 = ctx.currentTime + 0.08;
    gain.gain.setValueAtTime(0.0, t0);
    gain.gain.linearRampToValueAtTime(0.35, t0 + 0.03);
    let acc = 0;
    for (const e of events) {
      osc.frequency.setValueAtTime(e.freq, t0 + acc / 1000);
      acc += e.durationMs;
    }
    gain.gain.setValueAtTime(0.35, t0 + acc / 1000 - 0.03);
    gain.gain.linearRampToValueAtTime(0.0, t0 + acc / 1000);
    osc.start(t0); osc.stop(t0 + acc / 1000 + 0.05);
    sendNodesRef.current = { osc, gain };
    sendStartRef.current = Date.now();
    setStatus("playing");
    setStatusText("SSTV transmitting — hold the other phone still, volume up.");
    // live soundwave preview as it plays
    const wave = waveRef.current;
    const wctx = wave?.getContext("2d");
    const W = wave?.width ?? 0, H = wave?.height ?? 0;
    const sampleEvery = 24; // ms per x pixel
    const timer = window.setInterval(() => {
      const el = Date.now() - sendStartRef.current;
      setProgress(Math.min(1, el / total));
      setElapsed(`${(el / 1000).toFixed(1)}s / ${(total / 1000).toFixed(1)}s`);
      if (wctx && wave) {
        wctx.fillStyle = "#000"; wctx.fillRect(0, 0, W, H);
        wctx.strokeStyle = "rgba(255,255,255,.12)"; wctx.beginPath();
        wctx.moveTo(0, H / 2); wctx.lineTo(W, H / 2); wctx.stroke();
        let a = 0; wctx.fillStyle = "#fff";
        for (const e of events) {
          if (a > el) break;
          const x = (a / sampleEvery);
          const y = H / 2 - ((e.freq - 1500) / 1200) * (H * 0.42);
          wctx.fillRect(x, y - 1, Math.max(1, e.durationMs / sampleEvery), 2.5);
          a += e.durationMs;
        }
      }
      if (el >= total + 100) {
        if (sendTimerRef.current) clearInterval(sendTimerRef.current);
        sendTimerRef.current = null;
        setStatus("done"); setProgress(1);
        setStatusText("Transmission done. Play it again if the other phone missed it.");
      }
    }, 50);
    sendTimerRef.current = timer;
  }, [pixels, stopSend]);

  // sender pixel preview / soundwave
  useEffect(() => {
    if (screen !== "send") return;
    if (pixels) drawGray(canvasRef.current, pixels.width, pixels.height, pixels.data);
  }, [screen, pixels, drawGray]);

  // ---------- receiver ----------
  const stopListen = useCallback(() => {
    listeningRef.current = false;
    if (listenTimerRef.current) { clearInterval(listenTimerRef.current); listenTimerRef.current = null; }
    listenStreamRef.current?.getTracks().forEach((t) => t.stop());
    listenStreamRef.current = null;
    closeOrb();
    setStatus((s) => (s === "listening" || s === "leader" || s === "vis" || s === "header" || s === "data" ? "idle" : s));
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  function closeOrb() { /* orb redrawn by loop */ }

  const resetRx = useCallback(() => {
    rxRef.current = { w: 0, h: 0, data: new Uint8Array(0), cs: 0, col: 0, row: 0 };
    waveHistoryRef.current = [];
    decRef.current = {
      state: "waiting", stateStart: 0, lastDominant: 0, runStart: 0,
      visBits: [], nextSampleAt: 0, headerBits: [], headerBytes: [],
      curByte: 0, curByteBits: 0, curPixel: 0, curPixelBits: 0, firstPixelsAt: 0,
    };
    drawGray(canvasRef.current, 0, 0, new Uint8Array(0));
    const wctx = waveRef.current?.getContext("2d");
    if (wctx && waveRef.current) { wctx.fillStyle = "#000"; wctx.fillRect(0, 0, waveRef.current.width, waveRef.current.height); }
    setRxLabel(""); setRxHasImage(false); setRxHasWave(false);
  }, [drawGray]);

  const startListen = useCallback(async () => {
    stopListen();
    resetRx();
    const gen = ++listenGenRef.current;
    setStatus("listening");
    setStatusText("Requesting microphone…");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
    } catch {
      setStatus("error");
      setStatusText("Mic blocked — allow microphone access, then press Start listening again.");
      return;
    }
    if (gen !== listenGenRef.current) { stream.getTracks().forEach((t) => t.stop()); return; }
    const ctx = newAudioContext();
    listenCtxRef.current = ctx;
    void ctx.resume().catch(() => undefined);
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0;
    src.connect(analyser);
    listenStreamRef.current = stream;
    listenAnalyserRef.current = analyser;
    listeningRef.current = true;
    setStatusText("Listening — hold the sender phone near this one, volume up, quiet room.");

    const buf = new Float32Array(analyser.fftSize);
    const WINDOW = 288; // ~6ms at 48kHz: one SSTV data bit
    const hist = new Float32Array(WINDOW);
    let lastT = performance.now();

    const tick = () => {
      if (!listeningRef.current || gen !== listenGenRef.current) return;
      analyser.getFloatTimeDomainData(buf);
      // rolling window (last WINDOW samples)
      hist.set(buf.subarray(buf.length - WINDOW));
      // RMS level
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      levelSmoothRef.current = levelSmoothRef.current * 0.7 + rms * 0.3;
      drawOrbOrb();
      drawLevels();
      // soundwave history (dominant freq mapped to y, one point per tick)
      const mags = CANDIDATE_FREQS.map((f) => goertzel(hist, f, ctx.sampleRate));
      let dom = CANDIDATE_FREQS[0], best = -1;
      for (let i = 0; i < CANDIDATE_FREQS.length; i++) {
        if (mags[i] > best) { best = mags[i]; dom = CANDIDATE_FREQS[i]; }
      }
      waveHistoryRef.current.push(dom);
      if (waveHistoryRef.current.length > 900) waveHistoryRef.current.shift();
      drawWave();
      stepDecoder(dom, rms);
      lastT = performance.now();
      void lastT;
    };
    const timer = window.setInterval(tick, 4);
    listenTimerRef.current = timer;
    void timer;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopListen, resetRx]);

  function drawOrbOrb() {
    const c = orbRef.current; if (!c) return;
    const ctx = c.getContext("2d"); if (!ctx) return;
    const W = c.width, H = c.height;
    ctx.clearRect(0, 0, W, H);
    const cx = W / 2, cy = H / 2;
    const base = Math.min(W, H) * 0.30;
    const lvl = Math.min(1, levelSmoothRef.current * 6);
    const r = base * (1 + lvl * 0.55);
    // clean orb only: thin silver rim, empty black center
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(230,230,235,${0.35 + lvl * 0.6})`;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    // faint inner echo at higher levels
    ctx.beginPath();
    ctx.arc(cx, cy, r * (0.72 + lvl * 0.1), 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(255,255,255,${lvl * 0.18})`;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  function drawLevels() {
    const c = levelsRef.current; if (!c) return;
    const ctx = c.getContext("2d"); if (!ctx) return;
    const W = c.width, H = c.height;
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
    const lvl = Math.min(1, levelSmoothRef.current * 3);
    const bars = 36, bw = W / bars;
    for (let i = 0; i < bars; i++) {
      const target = lvl * (1 - (i / bars) * 0.35);
      const h = target * H;
      ctx.fillStyle = i / bars < lvl ? "#fff" : "#2a2a2c";
      ctx.fillRect(i * bw + 1, H - h, bw - 2, h);
    }
  }
  function drawWave() {
    const c = waveRef.current; if (!c) return;
    const ctx = c.getContext("2d"); if (!ctx) return;
    const W = c.width, H = c.height;
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(255,255,255,.12)"; ctx.beginPath();
    ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke();
    const hist = waveHistoryRef.current;
    if (!hist.length) return;
    const step = Math.max(2, Math.floor(W / 220));
    ctx.fillStyle = "#fff";
    for (let i = 0; i < hist.length; i += 2) {
      const x = (i / hist.length) * W;
      const f = hist[i];
      const y = H / 2 - ((f - 1500) / 1000) * (H * 0.4);
      ctx.fillRect(x, y - 1, step, 2);
    }
  }

  function stepDecoder(dom: number, rms: number) {
    const d = decRef.current;
    const now = performance.now();
    const loud = rms > 0.008;
    // dominant runs
    if (dom !== d.lastDominant) { d.lastDominant = dom; d.runStart = now; }
    const runMs = now - d.runStart;

    if (d.state === "waiting" || d.state === "leader") {
      if (dom === FVIS && runMs > 120 && loud) {
        d.state = "vis"; d.stateStart = now; d.visBits = []; d.nextSampleAt = now + VIS_BIT_MS / 2;
        setStatus("leader"); setStatusText("Leader found — reading SSTV header (VIS 40 · Robot36)…");
      }
      return;
    }
    if (d.state === "vis") {
      if (now >= d.nextSampleAt) {
        d.visBits.push(dom === F1 ? 1 : 0);
        d.nextSampleAt += VIS_BIT_MS;
        if (d.visBits.length >= 10) {
          // validate: start bit 0, stop bit 1
          if (d.visBits[0] === 0 && d.visBits[9] === 1) {
            d.state = "header"; d.headerBits = []; d.headerBytes = [];
            d.curByte = 0; d.curByteBits = 0; d.nextSampleAt = now + BIT_MS / 2;
            setStatus("header"); setStatusText("VIS ok — reading size + checksum…");
          } else {
            d.state = "waiting";
            setStatus("listening"); setStatusText("Header error — listening again…");
          }
        }
      }
      return;
    }
    if (d.state === "header") {
      if (now >= d.nextSampleAt) {
        d.nextSampleAt += BIT_MS;
        const bit = dom === F1 ? 1 : 0;
        d.curByte = (d.curByte << 1) | bit; d.curByteBits++;
        if (d.curByteBits === 8) {
          d.headerBytes.push(d.curByte);
          d.curByte = 0; d.curByteBits = 0;
          if (d.headerBytes.length === 3) {
            const [w, h, cs] = d.headerBytes;
            if (w >= 8 && w <= MAX_WIDTH && h >= 4 && h <= MAX_WIDTH) {
              rxRef.current = { w, h, data: new Uint8Array(w * h), cs, col: 0, row: 0 };
              d.state = "data"; d.curPixel = 0; d.curPixelBits = 0;
              setStatus("data"); setStatusText(`Receiving ${w}×${h} — columns drawing live…`);
              setRxLabel(`${w}×${h} SSTV · VIS 40`); setRxHasImage(true); setRxHasWave(true);
            } else {
              d.state = "waiting";
              setStatus("listening"); setStatusText("Header error — listening again…");
            }
          }
        }
      }
      return;
    }
    if (d.state === "data") {
      const rx = rxRef.current;
      // end of stream?
      if (dom === FEOC && runMs > 120) {
        d.state = "finished";
        const ok = checksum(rx.data) === rx.cs;
        setStatus("done");
        setStatusText(ok ? "Done ✓ checksum ok — image reconstructed." : "Done — checksum mismatch; play again closer/quiet.");
        drawColumn(canvasRef.current);
        return;
      }
      // column sync
      if (dom === FSYNC && runMs > 5) {
        if (rx.row === 0 && d.nextSampleAt === 0) {
          // entered new column: align bit clock to end of sync run
        }
        // when sync run ends, start pixels
        if (d.state === "data" && rx.row === 0 && d.curPixelBits === 0 && d.nextSampleAt === 0) {
          d.nextSampleAt = now + runMs + BIT_MS / 2;
        }
        return;
      }
      // pixel bits
      if (d.nextSampleAt === 0) d.nextSampleAt = now + BIT_MS / 2;
      if (now >= d.nextSampleAt && dom !== FSYNC) {
        d.nextSampleAt += BIT_MS;
        const bit = dom === F1 ? 1 : 0;
        d.curPixel = (d.curPixel << 1) | bit; d.curPixelBits++;
        if (d.curPixelBits === BITS_PER_PIXEL) {
          if (rx.col < rx.w) {
            rx.data[rx.row * rx.w + rx.col] = d.curPixel & 15;
            if (!d.firstPixelsAt) { d.firstPixelsAt = now; }
            // live: paint this column
            drawColumn(canvasRef.current);
          }
          rx.row++;
          d.curPixel = 0; d.curPixelBits = 0;
          if (rx.row >= rx.h) {
            rx.col++; rx.row = 0; d.nextSampleAt = 0; // wait for next sync
          }
        }
      }
      // safety: if we stalled waiting for sync but stream continues, reset clock
      if (d.nextSampleAt === 0 && !(dom === FSYNC)) d.nextSampleAt = now + BIT_MS / 2;
      return;
    }
    if (d.state === "finished") {
      return;
    }
    void DEFAULT_WIDTH;
  }

  // ---------- image handling ----------
  const encodeImage = useCallback((img: HTMLImageElement, targetW: number) => {
    const scale = targetW / img.width;
    const w = Math.max(8, Math.min(MAX_WIDTH, Math.round(targetW)));
    const h = Math.max(4, Math.min(MAX_WIDTH, Math.round(img.height * scale)));
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data;
    const data = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const lum = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
      data[i] = Math.round((lum / 255) * 15) & 15;
    }
    setPixels({ width: w, height: h, data });
    setProgress(0); setElapsed("");
    const est = Math.round(estimateSSTVms(w, h) / 1000);
    setStatusText(`${w}×${h} · SSTV Robot36 mono · ~${est}s to send`);
  }, []);

  const onFile = useCallback((f: File | undefined) => {
    if (!f) return;
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = () => {
      const targetW = RESOLUTIONS.find((r) => r.id === resId)?.width ?? DEFAULT_WIDTH;
      setImgURL(url);
      setSrcImg(img);
      encodeImage(img, targetW);
    };
    img.src = url;
  }, [resId, encodeImage]);

  // re-encode when resolution changes
  useEffect(() => {
    if (!srcImg) return;
    const targetW = RESOLUTIONS.find((r) => r.id === resId)?.width ?? DEFAULT_WIDTH;
    encodeImage(srcImg, targetW);
  }, [resId]); // eslint-disable-line react-hooks/exhaustive-deps

  // resting orb so the receiver never looks dead before listening
  // gentle breathing ring while idle; live loop takes over when listening
  useEffect(() => {
    if (screen !== "listen") return;
    let raf = 0, alive = true;
    const loop = () => {
      if (!alive || listeningRef.current) { raf = requestAnimationFrame(loop); return; }
      const tt = performance.now() / 1000;
      levelSmoothRef.current = 0.045 + Math.sin(tt * 1.2) * 0.025;
      drawOrbOrb();
      if (!levelsRef.current?.hasAttribute("data-drawn")) drawLevels();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    // draw placeholders once
    drawLevels();
    const wctx = waveRef.current?.getContext("2d");
    if (wctx && waveRef.current) { wctx.fillStyle = "#000"; wctx.fillRect(0,0,waveRef.current.width,waveRef.current.height); wctx.strokeStyle="rgba(255,255,255,.15)"; wctx.beginPath(); wctx.moveTo(0,waveRef.current.height/2); wctx.lineTo(waveRef.current.width,waveRef.current.height/2); wctx.stroke(); }
    drawGray(canvasRef.current, 0, 0, new Uint8Array(0));
    return () => { alive = false; cancelAnimationFrame(raf); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen]);

  // mark receiver placeholders when live data arrives
  useEffect(() => {
    if (rxRef.current.w > 0) setRxHasImage(true);
    else if (status !== "data") setRxHasImage(false);
    if (waveHistoryRef.current.length > 4) setRxHasWave(true);
  }, [status, rxLabel]);

  useEffect(() => () => { stopSend(); stopListen(); }, [stopSend, stopListen]);

  const goStart = () => { stopSend(); stopListen(); setScreen("start"); setStatus("idle"); setStatusText("Choose Sender or Receiver."); };

  return (
    <div className="wrap">
      <header>
        <div className="eyebrow">PixEcho</div>
        <h1>Picture to<br />sound to picture.</h1>
        <p className="sub">Two phones. One shows an image. The other draws it live from the tones.</p>
      </header>

      {screen === "start" && (
        <>
          <div className="startGrid">
            <button className="choice" onClick={() => { setScreen("send"); setStatusText("Upload an image to encode as SSTV."); }}>
              <span className="index">01 — Send</span>
              <span className="row"><b>Sender</b><ArrowRightIcon /></span>
              <small>Upload an image. We turn each pixel into SSTV tones — Robot36, 1100/1500 Hz data, 1200 Hz sync.</small>
            </button>
            <button className="choice" onClick={() => { setScreen("listen"); setStatusText("Open the receiver."); }}>
              <span className="index">02 — Receive</span>
              <span className="row"><b>Receiver</b><ArrowRightIcon /></span>
              <small>Pure SSTV decoder. Point it at the sender phone and watch the image draw itself, column by column.</small>
            </button>
          </div>
          <p className="center small">Standard SSTV tones · phone-slowed timing · quiet room, phones close, volume up.</p>
        </>
      )}

      {screen === "send" && (
        <div className="card">
          <button className="back" onClick={goStart}>← Back</button>
          <label className="big">
            <ArrowUpIcon />
            <b>{pixels ? "Change image" : "Upload an image"}</b>
            <small>JPG or PNG · pick a size below, then we shrink it to that width so it can travel through the air</small>
            <input type="file" accept="image/*" onChange={(e) => onFile(e.target.files?.[0])} />
          </label>
          <div className="resBlock">
            <div className="resLabel">SEND SIZE</div>
            <div className="resGrid">
              {RESOLUTIONS.map((r) => (
                <button key={r.id} className={`resBtn${resId === r.id ? " active" : ""}`} onClick={() => setResId(r.id)}>{r.label}</button>
              ))}
            </div>
            <div className="resHint">
              {RESOLUTIONS.find((r) => r.id === resId)?.width}px wide
              {pixels ? ` · ~${Math.round(estimateSSTVms(pixels.width, pixels.height) / 1000)}s to send · first pixels in ~2s` : resId === "small" ? " · fastest, smallest" : resId === "medium" ? " · balanced size (default)" : resId === "large" ? " · sharper, slower" : " · sharpest, slowest — upload to see exact time"}
            </div>
          </div>
          {pixels && (
            <>
              <div className="tinyWrap">
                <div className="fieldLabel">YOUR IMAGE — PIXELS</div>
                <canvas ref={canvasRef} width={480} height={300} className="soundwave" />
                <figcaption>{pixels.width}×{pixels.height} · 16 gray levels</figcaption>
              </div>
              <div className="tinyWrap">
                <div className="fieldLabel">SOUNDWAVE — SSTV TONES OUT</div>
                <canvas ref={waveRef} width={480} height={120} className="soundwave" />
                <figcaption>Plays as tones when you press Play</figcaption>
              </div>
              <div className="progress"><i style={{ width: `${Math.round(progress * 100)}%` }} /></div>
              <div className="status playing"><span className="dot" /><span>{statusText}{elapsed ? ` · ${elapsed}` : ""}</span></div>
              {status === "playing"
                ? <button className="primary stop" onClick={stopSend}><StopIcon /> Stop</button>
                : <button className="primary" onClick={playSend}><PlayIcon /> Play SSTV tones</button>}
              <p className="note">Bigger size = clearer, but slower — the air link is slow. First columns appear in ~2s at any size.</p>
            </>
          )}
          {!pixels && (
            <div className="status"><span className="dot" /><span>{statusText}</span></div>
          )}
          <p className="note">Frequencies: 1100 Hz = 0 · 1500 Hz = 1 · 1200 Hz = sync/leader · 1900 Hz = VIS · 2300 Hz = end.</p>
        </div>
      )}

      {screen === "listen" && (
        <div className="card">
          <button className="back" onClick={goStart}>← Back</button>
          <div className="tinyWrap">
            <div className="fieldLabel">LISTENING ORB</div>
            <canvas ref={orbRef} width={448} height={448} className="orb" />
            <figcaption>{listeningRef.current ? "Ring is live sound level" : "Breathing — tap Start listening"}</figcaption>
          </div>
          <div className="tinyWrap">
            <div className="fieldLabel">SOUND LEVEL</div>
            <canvas ref={levelsRef} width={480} height={56} className="levels" />
          </div>
          <div className="status live"><span className="dot" /><span>{statusText}</span></div>
          <div className="tinyWrap">
            <div className="fieldLabel">RECEIVED IMAGE — DRAWS LIVE</div>
            <div className="placeholder">
              <canvas ref={canvasRef} width={480} height={320} className="soundwave" />
              {!rxHasImage && <div className="placeholderText">Waiting for tones…<small>Sender plays SSTV, this draws itself</small></div>}
            </div>
            <figcaption>{rxLabel || "Nothing yet — press Start listening"}</figcaption>
          </div>
          <div className="tinyWrap">
            <div className="fieldLabel">INCOMING SOUNDWAVE</div>
            <div className="placeholder">
              <canvas ref={waveRef} width={480} height={110} className="soundwave" />
              {!rxHasWave && <div className="placeholderText">Waiting for tones…<small>Live frequency stream appears here</small></div>}
            </div>
          </div>
          <button className="primary stop" onClick={stopListen}><StopIcon /> Stop</button>
          <button className="primary" onClick={() => void startListen()}><SignalIcon /> Start listening</button>
          <button className="back" onClick={resetRx}>Reset picture</button>
          <p className="note">Pure SSTV decoder: it reads the changing frequencies and rebuilds the image. Phones close, volume up, quiet room.</p>
        </div>
      )}
    </div>
  );
}
