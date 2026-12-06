import { useCallback, useEffect, useRef, useState } from "react";
import "./App.css";
import {
  BIT_MS, VIS_BIT_MS, CANDIDATE_FREQS,
  F0, FSYNC, F1, FVIS, FEOC, type ResId,
  DEFAULT_WIDTH, MAX_WIDTH, MAX_DIM, BITS_PER_PIXEL, RESOLUTIONS, MODE_RLE,
  chooseMode,
  buildSSTVSequence, buildSSTVSequenceGen, checksum, estimateSSTVms, formatDuration,
  type ToneEvent,
} from "./audio";
import { dominantInto, rmsLevel, freqToY } from "./dsp";

type Screen = "start" | "send" | "listen";
type Status = "idle" | "listening" | "leader" | "vis" | "header" | "data" | "playing" | "done" | "error";

function newAudioContext(): AudioContext {
  return new (window.AudioContext || (window as any).webkitAudioContext)();
}
function fmtElapsed(sec: number): string {
  if (sec < 60) return `${sec.toFixed(1)}s`;
  if (sec < 3600) return `${(sec / 60).toFixed(1)} min`;
  return `${(sec / 3600).toFixed(1)} h`;
}


const ArrowUpIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
);
const PlayIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg>
);
const StopIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5" /></svg>
);
const MicIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><rect x="9" y="2.5" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.5" /></svg>
);
const SaveIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg>
);
const BackIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6" /></svg>
);
const ArrowRightIcon = () => (
  <svg className="arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
);

type RxState = { w: number; h: number; data: Uint8Array; cs: number; col: number; row: number; mode: number };

export default function App() {
  const [screen, setScreen] = useState<Screen>("start");
  const [status, setStatus] = useState<Status>("idle");
  const [statusText, setStatusText] = useState("Choose Sender or Receiver.");
  const [pixels, setPixels] = useState<{ width: number; height: number; data: Uint8Array; mode: number; estMs: number } | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [resId, setResId] = useState<ResId>("small");
  const [srcImg, setSrcImg] = useState<HTMLImageElement | null>(null);
  const [rxHasImage, setRxHasImage] = useState(false);
  const [rxLabel, setRxLabel] = useState("");

  // sender refs (refs only on hot path — no setState per tick)
  const sendCtxRef = useRef<AudioContext | null>(null);
  const sendSourceRef = useRef<{ stop: () => void } | null>(null);
  const sendOscRef = useRef<{ osc: OscillatorNode; gain: GainNode } | null>(null);
  const sendTimerRef = useRef<number | null>(null);
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const elapsedRef = useRef<HTMLSpanElement | null>(null);
  const waveBucketsRef = useRef<Float32Array | null>(null);
  const liveFreqHistRef = useRef<number[]>([]);
  void liveFreqHistRef;

  // receiver refs
  const listenStreamRef = useRef<MediaStream | null>(null);
  const listenCtxRef = useRef<AudioContext | null>(null);
  const listenTimerRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scopeWrapRef = useRef<HTMLDivElement | null>(null);
  const levelsRef = useRef<HTMLCanvasElement | null>(null);
  const waveRef = useRef<HTMLCanvasElement | null>(null);
  const listenGenRef = useRef(0);
  const listeningRef = useRef(false);
  const levelSmoothRef = useRef(0);
  const waveHistoryRef = useRef<number[]>([]);
  const rxRef = useRef<RxState>({ w: 0, h: 0, data: new Uint8Array(0), cs: 0, col: 0, row: -1, mode: 0 });
  // offscreen at native rx resolution (1:1) + ImageData (the real pixel store)
  const rxOffRef = useRef<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; img: ImageData } | null>(null);
  const grayOffRef = useRef<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; img: ImageData } | null>(null);
  const tickRef = useRef(0);
  const lastBlitRef = useRef(0);
  const meterGradRef = useRef<{ h: number; grad: CanvasGradient } | null>(null);
  // reused decode buffers (allocated once per session)
  const bufRef = useRef(new Float32Array(1024));
  const histRef = useRef(new Float32Array(512));
  const magsRef = useRef(new Float32Array(5));
  const debugRef = useRef<HTMLSpanElement | null>(null);

  const decRef = useRef({
    state: "waiting" as "waiting" | "leader" | "vis" | "header" | "data" | "finished",
    lastDominant: 0, runStart: 0,
    visBits: [] as number[], nextSampleAt: 0,
    headerBytes: [] as number[], curByte: 0, curByteBits: 0,
    curPixel: 0, curPixelBits: 0,
    rleTok: 0, rleTokBits: 0, rleLeft: 0, rleLvl: 0, rowFilled: 0, inSync: false,
  });

  // ---------- cheap drawing (ImageData, no per-pixel fillRect) ----------
  const drawGray = useCallback((canvas: HTMLCanvasElement | null, w: number, h: number, data: Uint8Array) => {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const W = canvas.width, H = canvas.height;
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
    if (!w || !h || !data.length) return;
    let off = grayOffRef.current;
    if (!off || off.canvas.width !== w || off.canvas.height !== h) {
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const octx = c.getContext("2d")!;
      const img = octx.createImageData(w, h);
      off = { canvas: c, ctx: octx, img };
      grayOffRef.current = off;
    }
    const d = off.img.data;
    for (let i = 0; i < data.length && i < w * h; i++) {
      const v = (data[i] * 17) & 255; // 0..15 -> 0..255 (×17 = exact)
      const o = i * 4;
      d[o] = v; d[o + 1] = v; d[o + 2] = v; d[o + 3] = 255;
    }
    off.ctx.putImageData(off.img, 0, 0);
    ctx.imageSmoothingEnabled = false;
    // fit width inside canvas, vertically centered
    const scale = Math.min(W / w, H / h);
    const dw = Math.max(1, Math.round(w * scale)), dh = Math.max(1, Math.round(h * scale));
    ctx.drawImage(off.canvas, Math.round((W - dw) / 2), Math.round((H - dh) / 2), dw, dh);
  }, []);

  // Fit the offscreen native image into the scope canvas, centered, with a bright scan edge.
  const blitRx = useCallback(() => {
    const canvas = canvasRef.current;
    const rx = rxRef.current;
    const off = rxOffRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const W = canvas.width, H = canvas.height;
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
    if (!off || !rx.w || !rx.h) return;
    off.ctx.putImageData(off.img, 0, 0);
    const scale = Math.min(W / rx.w, H / rx.h);
    const dw = Math.max(1, Math.round(rx.w * scale)), dh = Math.max(1, Math.round(rx.h * scale));
    const dx = Math.round((W - dw) / 2), dy = Math.round((H - dh) / 2);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(off.canvas, dx, dy, dw, dh);
    // bright scan edge at current row (top→down progress)
    const edgeY = dy + Math.round((Math.max(0, rx.row) / rx.h) * dh);
    if (rx.row >= 0 && rx.row < rx.h) {
      ctx.fillStyle = "rgba(255,255,255,.85)";
      ctx.fillRect(dx, edgeY, dw, 2);
    }
  }, []);

  const paintPixel = useCallback((x: number, y: number, lvl: number) => {
    const off = rxOffRef.current;
    if (!off) return;
    const v = (lvl * 17) & 255;
    const o = (y * off.img.width + x) * 4;
    off.img.data[o] = v; off.img.data[o + 1] = v; off.img.data[o + 2] = v; off.img.data[o + 3] = 255;
  }, []);

  // ---------- sender ----------
  const stopSend = useCallback(() => {
    if (sendTimerRef.current) { window.clearInterval(sendTimerRef.current); sendTimerRef.current = null; }
    try { sendSourceRef.current?.stop(); } catch { /* stopped */ }
    sendSourceRef.current = null;
    try { sendOscRef.current?.osc.stop(); } catch { /* stopped */ }
    sendOscRef.current = null;
    setStatus((s) => (s === "playing" ? "idle" : s));
    setStatusText("Stopped.");
  }, []);

  // Precompute bucketed preview (≤600 buckets) so the 250ms tick never loops all events.
  const bucketize = useCallback((events: ToneEvent[], total: number): Float32Array => {
    const N = 600;
    const buckets = new Float32Array(N);
    const weights = new Float32Array(N);
    let acc = 0;
    for (const e of events) {
      const idx = Math.min(N - 1, Math.floor((acc / total) * N));
      buckets[idx] += e.freq * e.durationMs;
      weights[idx] += e.durationMs;
      acc += e.durationMs;
    }
    for (let i = 0; i < N; i++) if (weights[i] > 0) buckets[i] /= weights[i];
    let last = buckets[0];
    for (let i = 0; i < N; i++) { if (weights[i] === 0) buckets[i] = last; else last = buckets[i]; }
    return buckets;
  }, []);

  const drawBuckets = useCallback((frac: number) => {
    const wave = waveRef.current;
    const buckets = waveBucketsRef.current;
    if (!wave || !buckets) return;
    const ctx = wave.getContext("2d");
    if (!ctx) return;
    const W = wave.width, H = wave.height;
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(255,255,255,.12)";
    ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke();
    const n = Math.max(1, Math.floor(buckets.length * Math.min(1, frac)));
    ctx.fillStyle = "#fff";
    for (let i = 0; i < n; i++) {
      const x = (i / buckets.length) * W;
      const y = freqToY(buckets[i], H);
      ctx.fillRect(x, y - 1, Math.max(1, W / buckets.length), 2);
    }
  }, []);

  const updateProgressRefs = useCallback((frac: number, elSec: number, totalSec: number) => {
    if (progressBarRef.current) progressBarRef.current.style.width = `${Math.round(frac * 100)}%`;
    if (elapsedRef.current) elapsedRef.current.textContent = ` · ${fmtElapsed(elSec)} / ${fmtElapsed(totalSec)}`;
  }, []);

  const playSend = useCallback(() => {
    if (!pixels) return;
    stopSend();
    const ctx = sendCtxRef.current ?? newAudioContext();
    sendCtxRef.current = ctx;
    void ctx.resume().catch(() => undefined);
    const { width: w, height: h, data } = pixels;
    const totalMs = pixels.estMs;
    const totalSec = totalMs / 1000;
    const isOriginal = resId === "original";
    const useBuffer = !isOriginal && totalMs < 200_000;

    setStatus("playing");
    setStatusText(pixels.mode === MODE_RLE ? `SSTV transmitting (RLE compressed — flat areas compress, simple images take seconds) — hold the other phone still, volume up.` : `SSTV transmitting — hold the other phone still, volume up.`);

    if (useBuffer) {
      // Single pre-rendered AudioBuffer — no per-bit oscillator scheduling, no lag.
      const events = buildSSTVSequence(w, h, data);
      const sr = 22050;
      const totalSamples = Math.ceil((totalMs / 1000) * sr);
      const buffer = ctx.createBuffer(1, totalSamples, sr);
      const out = buffer.getChannelData(0);
      let idx = 0, phase = 0;
      const fade = Math.min(48, Math.floor(sr * 0.002));
      for (const e of events) {
        const n = Math.round((e.durationMs / 1000) * sr);
        const step = (2 * Math.PI * e.freq) / sr;
        for (let i = 0; i < n && idx < totalSamples; i++) {
          phase += step;
          let s = Math.sin(phase) * 0.9; // full blast — the tone has to reach the other phone
          if (i < fade) s *= i / fade;
          else if (i > n - fade) s *= (n - i) / fade;
          out[idx++] = s;
        }
      }
      waveBucketsRef.current = bucketize(events, totalMs);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      const t0 = ctx.currentTime + 0.08;
      src.start(t0);
      sendSourceRef.current = src;
      const timer = window.setInterval(() => {
        const el = Math.max(0, ctx.currentTime - t0);
        const frac = Math.min(1, el / totalSec);
        updateProgressRefs(frac, el, totalSec);
        drawBuckets(frac);
        if (el >= totalSec + 0.1) {
          if (sendTimerRef.current) window.clearInterval(sendTimerRef.current);
          sendTimerRef.current = null;
          setStatus("done");
          setStatusText("Transmission done. Play it again if the other phone missed it.");
        }
      }, 250);
      sendTimerRef.current = timer;
      return;
    }

    // Incremental path (L/Full/Original): stream tones with 2s lookahead.
    const eventsArr = isOriginal ? null : buildSSTVSequence(w, h, data);
    if (eventsArr) waveBucketsRef.current = bucketize(eventsArr, totalMs);
    else waveBucketsRef.current = null;
    const gen = buildSSTVSequenceGen(w, h, data);
    let nextEvent: ToneEvent | null = eventsArr ? eventsArr[0] : (gen.next().value ?? null);
    let eventIdx = 1;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0.9; // full blast — the tone has to reach the other phone
    osc.type = "sine";
    osc.frequency.value = nextEvent?.freq ?? 1900;
    osc.connect(gain); gain.connect(ctx.destination);
    const t0 = ctx.currentTime + 0.08;
    osc.start(t0);
    sendOscRef.current = { osc, gain };
    let nextTime = t0;
    let scheduledMs = 0;
    const liveHist: number[] = [];
    const schedule = () => {
      while (nextTime < ctx.currentTime + 2.0 && nextEvent) {
        osc.frequency.setValueAtTime(nextEvent.freq, nextTime);
        nextTime += nextEvent.durationMs / 1000;
        scheduledMs += nextEvent.durationMs;
        liveHist.push(nextEvent.freq);
        if (liveHist.length > 600) liveHist.splice(0, 200);
        if (eventsArr) {
          eventIdx++;
          nextEvent = eventsArr[eventIdx] ?? null;
        } else {
          nextEvent = (gen.next().value ?? null) as ToneEvent | null;
        }
      }
    };
    schedule();
    const timer = window.setInterval(() => {
      if (!nextEvent && nextTime <= ctx.currentTime) {
        // everything scheduled and played
        if (nextTime < ctx.currentTime) {
          if (sendTimerRef.current) window.clearInterval(sendTimerRef.current);
          sendTimerRef.current = null;
          setStatus("done");
          setStatusText("Transmission done. Play it again if the other phone missed it.");
          updateProgressRefs(1, totalSec, totalSec);
          return;
        }
      }
      schedule();
      const el = Math.max(0, ctx.currentTime - t0);
      const frac = Math.min(1, el / totalSec);
      updateProgressRefs(frac, el, totalSec);
      if (waveBucketsRef.current) drawBuckets(frac);
      else {
        // Original: live scrolling trace of the frequencies scheduled recently
        const wave = waveRef.current;
        const wctx = wave?.getContext("2d");
        if (wctx && wave) {
          const W = wave.width, H = wave.height;
          wctx.fillStyle = "#000"; wctx.fillRect(0, 0, W, H);
          wctx.strokeStyle = "rgba(255,255,255,.12)";
          wctx.beginPath(); wctx.moveTo(0, H / 2); wctx.lineTo(W, H / 2); wctx.stroke();
          wctx.fillStyle = "#fff";
          const n = liveHist.length;
          for (let i = 0; i < n; i++) {
            const x = (i / Math.max(1, n)) * W;
            const y = freqToY(liveHist[i], H);
            wctx.fillRect(x, y - 1, 2, 2);
          }
        }
      }
    }, 250);
    sendTimerRef.current = timer;
    void scheduledMs;
  }, [pixels, stopSend, resId, bucketize, drawBuckets, updateProgressRefs]);

  useEffect(() => {
    if (screen !== "send") return;
    if (pixels) drawGray(canvasRef.current, pixels.width, pixels.height, pixels.data);
  }, [screen, pixels, drawGray]);

  // ---------- receiver ----------
  const stopListen = useCallback(() => {
    listeningRef.current = false;
    setIsListening(false);
    if (listenTimerRef.current) { window.clearInterval(listenTimerRef.current); listenTimerRef.current = null; }
    listenStreamRef.current?.getTracks().forEach((t) => t.stop());
    listenStreamRef.current = null;
    setStatus((s) => (s === "listening" || s === "leader" || s === "vis" || s === "header" || s === "data" || s === "playing" ? "idle" : s));
  }, []);

  const resetRx = useCallback(() => {
    rxRef.current = { w: 0, h: 0, data: new Uint8Array(0), cs: 0, col: 0, row: -1, mode: 0 };
    rxOffRef.current = null;
    waveHistoryRef.current = [];
    decRef.current = {
      state: "waiting", lastDominant: 0, runStart: 0,
      visBits: [], nextSampleAt: 0, headerBytes: [], curByte: 0, curByteBits: 0, curPixel: 0, curPixelBits: 0, rleTok: 0, rleTokBits: 0, rleLeft: 0, rleLvl: 0, rowFilled: 0, inSync: false,
    };
    const c = canvasRef.current;
    if (c) { const x = c.getContext("2d"); if (x) { x.fillStyle = "#000"; x.fillRect(0, 0, c.width, c.height); } }
    const wctx = waveRef.current?.getContext("2d");
    if (wctx && waveRef.current) { wctx.fillStyle = "#000"; wctx.fillRect(0, 0, waveRef.current.width, waveRef.current.height); }
    drawLevelsFlat();
    setRxLabel(""); setRxHasImage(false);
    if (debugRef.current) debugRef.current.textContent = "VIS — · rows 0 · last quiet";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveRx = useCallback(() => {
    const rx = rxRef.current;
    if (!rx.w) return;
    // Save at full decoded resolution (native), not the scaled display canvas.
    const c = document.createElement("canvas");
    c.width = rx.w; c.height = rx.h;
    const g = c.getContext("2d")!;
    const img = g.createImageData(rx.w, rx.h);
    const d = img.data;
    for (let i = 0; i < rx.data.length && i < rx.w * rx.h; i++) {
      const v = (rx.data[i] * 17) & 255;
      const o = i * 4;
      d[o] = v; d[o + 1] = v; d[o + 2] = v; d[o + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    const a = document.createElement("a");
    a.download = "pixecho.png";
    a.href = c.toDataURL("image/png");
    a.click();
  }, []);

  // throttled UI draws (~30fps) — called from the decode tick, never per-pixel
  function drawLevelsFlat() {
    const c = levelsRef.current; if (!c) return;
    const ctx = c.getContext("2d"); if (!ctx) return;
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, c.width, c.height);
  }
  function drawLevels() {
    const c = levelsRef.current; if (!c) return;
    const ctx = c.getContext("2d"); if (!ctx) return;
    const W = c.width, H = c.height;
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
    const lvl = listeningRef.current ? Math.min(1, levelSmoothRef.current * 3.2) : 0;
    const h = Math.round(lvl * H);
    if (h <= 0) return;
    let grad = meterGradRef.current;
    if (!grad || grad.h !== H) {
      const g = ctx.createLinearGradient(0, H, 0, 0);
      g.addColorStop(0, "#fff"); g.addColorStop(0.7, "#d8d8de"); g.addColorStop(1, "#8a8a8e");
      grad = { h: H, grad: g };
      meterGradRef.current = grad;
    }
    ctx.fillStyle = grad.grad;
    ctx.fillRect(0, H - h, W, h);
  }
  function drawWave() {
    const c = waveRef.current; if (!c) return;
    const ctx = c.getContext("2d"); if (!ctx) return;
    const W = c.width, H = c.height;
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
    // faint grid at each SSTV frequency so the trace reads clearly
    ctx.strokeStyle = "rgba(255,255,255,.10)";
    ctx.lineWidth = 1;
    for (const f of CANDIDATE_FREQS) {
      const y = freqToY(f, H);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    const hist = waveHistoryRef.current;
    if (!hist.length) {
      // idle: faint flat mic line so the strip still reads alive (honest: silence is flat)
      ctx.strokeStyle = "rgba(255,255,255,.12)";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke();
      return;
    }
    // polyline through at most W points (downsample — no fillRects/tick);
    // bright core + soft glow reads instantly as soundwaves.
    ctx.strokeStyle = "rgba(255,255,255,.16)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    {
      const step = Math.max(1, Math.floor(hist.length / W));
      for (let i = 0, x = 0; i < hist.length && x <= W; i += step, x += 1) {
        const y = hist[i] === 0 ? H / 2 : freqToY(hist[i], H); // 0 = silence -> flat
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    const step = Math.max(1, Math.floor(hist.length / W));
    for (let i = 0, x = 0; i < hist.length && x <= W; i += step, x += 1) {
      const y = hist[i] === 0 ? H / 2 : freqToY(hist[i], H); // 0 = silence -> flat
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Row-major decoder (top→down). Runs in refs only; setStatus only on transitions.
  // The bit clock is ANCHORED to tone edges, never free-running: VIS bits anchor on
  // the final short FVIS ending into VIS bit 0, the header anchors on the end of the
  // VIS, and each data row anchors on its sync ending. Sampling at bit centers keeps
  // a 3ms bit inside its window at 1ms ticks — no phase drift, no skipped rows.
  function stepDecoder(dom: number, rms: number) {
    const d = decRef.current;
    const now = performance.now();
    const loud = rms > 0.008;
    // dominant transitions: prevDom + prevRunMs describe the run that just ended
    let prevDom = 0, prevRunMs = -1;
    if (dom !== d.lastDominant) {
      prevDom = d.lastDominant;
      prevRunMs = now - d.runStart;
      d.lastDominant = dom;
      d.runStart = now;
    }
    const runMs = now - d.runStart;

    if (d.state === "waiting" || d.state === "leader") {
      if (dom === FVIS && runMs > 120 && loud) {
        d.state = "vis"; d.visBits = []; d.nextSampleAt = 0; // wait for the VIS edge
        setStatus("leader"); setStatusText("Leader found — reading SSTV header (VIS 40 · Robot36)…");
      }
      return;
    }
    if (d.state === "vis") {
      if (d.nextSampleAt === 0) {
        // anchor on the final short FVIS (10ms) ending into VIS bit 0 (F0/F1);
        // the 300ms leader and the sync-gap FVIS runs do not match this edge.
        if (prevDom === FVIS && prevRunMs >= 5 && prevRunMs <= 60 && (dom === F0 || dom === F1)) {
          d.visBits = [];
          d.nextSampleAt = d.runStart + VIS_BIT_MS / 2;
        }
        return;
      }
      if (now >= d.nextSampleAt) {
        d.nextSampleAt += VIS_BIT_MS;
        d.visBits.push(dom === F1 ? 1 : 0);
        if (d.visBits.length >= 10) {
          if (d.visBits[0] === 0 && d.visBits[9] === 1) {
            d.state = "header"; d.headerBytes = [];
            d.curByte = 0; d.curByteBits = 0;
            // header follows VIS back-to-back: bit 0 center = VIS bit 9 center + 15 + 1.5ms
            d.nextSampleAt = now + VIS_BIT_MS / 2 + BIT_MS / 2;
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
          if (d.headerBytes.length === 6) {
            const [mode, wHi, wLo, hHi, hLo, cs] = d.headerBytes;
            const w = (wHi << 8) | wLo;
            const h = (hHi << 8) | hLo;
            if (w >= 8 && w <= MAX_DIM && h >= 4 && h <= MAX_DIM && w * h <= 48_000_000) {
              rxRef.current = { w, h, data: new Uint8Array(w * h), cs, col: 0, row: -1, mode };
              // native offscreen at 1:1 + black ImageData
              const offC = document.createElement("canvas");
              offC.width = w; offC.height = h;
              const octx = offC.getContext("2d")!;
              const img = octx.createImageData(w, h);
              for (let i = 0; i < img.data.length; i += 4) img.data[i + 3] = 255;
              rxOffRef.current = { canvas: offC, ctx: octx, img };
              d.state = "data"; d.curPixel = 0; d.curPixelBits = 0;
              d.rleTok = 0; d.rleTokBits = 0; d.inSync = false; d.nextSampleAt = 0;
              setStatus("data"); setStatusText(`Receiving ${w}×${h} — rows drawing top→down…`);
              setRxLabel(`${w}×${h} SSTV · VIS 40`); setRxHasImage(true);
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
      if (dom === FEOC && runMs > 120) {
        d.state = "finished";
        const ok = checksum(rx.data) === rx.cs;
        setStatus("done");
        setStatusText(ok ? "Done ✓ checksum ok — image reconstructed." : "Done — checksum mismatch; play again closer/quiet.");
        blitRx();
        return;
      }
      // row sync: 1200Hz for 10ms at the start of each row — advance the row
      // exactly once per sync run, then anchor the bit clock on the sync ending.
      if (dom === FSYNC) {
        if (runMs > 3 && !d.inSync) {
          d.inSync = true;
          rx.row++;
          rx.col = 0;
          d.curPixel = 0; d.curPixelBits = 0;
          d.rleTok = 0; d.rleTokBits = 0;
          d.nextSampleAt = 0;
        }
        return;
      }
      if (d.inSync) {
        d.inSync = false;
        d.nextSampleAt = d.runStart + BIT_MS / 2; // center of this row's first data bit
      }
      if (rx.row < 0 || rx.row >= rx.h) return;
      if (d.nextSampleAt === 0 || d.nextSampleAt > now + BIT_MS) d.nextSampleAt = now + BIT_MS / 2;
      if (now < d.nextSampleAt) return;
      d.nextSampleAt += BIT_MS;
      const bit = dom === F1 ? 1 : 0;
      if (rx.mode === MODE_RLE) {
        // RLE: 16-bit tokens (12-bit run count + 4-bit level) per row
        d.rleTok = (d.rleTok << 1) | bit; d.rleTokBits++;
        if (d.rleTokBits === 16) {
          const count = d.rleTok >> 4, lvl = d.rleTok & 15;
          d.rleTok = 0; d.rleTokBits = 0;
          const n = Math.min(count, rx.w - rx.col);
          const base = rx.row * rx.w + rx.col;
          const before = rx.col;
          for (let c = 0; c < n; c++) { rx.data[base + c] = lvl; paintPixel(rx.col + c, rx.row, lvl); }
          rx.col += n;
          if (rx.col >= rx.w) blitRx();
          else if (Math.floor(rx.col / 32) !== Math.floor(before / 32)) blitRx();
        }
      } else {
        // raw: 4 bits per pixel, MSB first
        d.curPixel = (d.curPixel << 1) | bit; d.curPixelBits++;
        if (d.curPixelBits === BITS_PER_PIXEL) {
          const lvl = d.curPixel & 15;
          d.curPixel = 0; d.curPixelBits = 0;
          if (rx.col < rx.w && rx.row < rx.h) {
            rx.data[rx.row * rx.w + rx.col] = lvl;
            paintPixel(rx.col, rx.row, lvl);
          }
          rx.col++;
          // live: blit every 32px within the row + full blit on row complete
          if (rx.col % 32 === 0) blitRx();
          if (rx.col >= rx.w) blitRx();
        }
      }
      return;
    }
  }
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
    setIsListening(true);
    const ctx = newAudioContext();
    listenCtxRef.current = ctx;
    void ctx.resume().catch(() => undefined);
    const src = ctx.createMediaStreamSource(stream);
    const gain = ctx.createGain();
    gain.gain.value = 2.5; // mic gain up: a quiet phone tone must clear the decode threshold
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0;
    src.connect(gain);
    gain.connect(analyser);
    listenStreamRef.current = stream;
    listeningRef.current = true;
    setStatusText("Listening — hold the sender phone near this one, volume up, quiet room.");
    tickRef.current = 0;
    const buf = bufRef.current;
    const hist = histRef.current;
    const mags = magsRef.current;
    // 6ms analysis window: long enough to separate 1100 vs 1200 Hz,
    // short enough to still see single 5ms data bits.
    const WINDOW = Math.max(32, Math.round((6 / 1000) * ctx.sampleRate));
    const tick = () => {
      if (!listeningRef.current || gen !== listenGenRef.current) return;
      analyser.getFloatTimeDomainData(buf);
      hist.set(buf.subarray(buf.length - WINDOW));
      const rms = rmsLevel(buf);
      levelSmoothRef.current = levelSmoothRef.current * 0.7 + rms * 0.3;
      const dom = dominantInto(hist, ctx.sampleRate, mags);
      const loudNow = rms > 0.008;
      // Honest waterfall: only real tones draw a trace; silence records 0 (flat midline), never fake spikes.
      waveHistoryRef.current.push(loudNow ? dom : 0);
      if (waveHistoryRef.current.length > 1200) waveHistoryRef.current.splice(0, 400); // amortized, no shift-per-tick
      stepDecoder(dom, rms);
      // UI at ~30fps only (every 32nd tick at 1ms) — DSP stays full-rate
      tickRef.current++;
      // Honest debug readout, updated twice a second straight into the DOM (no React re-render)
      if (tickRef.current % 500 === 0 && debugRef.current) {
        const rxd = rxRef.current;
        const visOk = decRef.current.state !== "waiting" && decRef.current.state !== "leader";
        const rows = Math.max(0, rxd.row + 1);
        debugRef.current.textContent = `VIS ${visOk ? "✓" : "—"} · rows ${rows}${rxd.h ? `/${rxd.h}` : ""} · last ${loudNow ? `${dom} Hz` : "quiet"}`;
      }
      if (tickRef.current % 32 === 0) { drawLevels(); drawWave(); }
      void lastBlitRef;
    };
    const timer = window.setInterval(tick, 1);
    listenTimerRef.current = timer;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopListen, resetRx, blitRx, paintPixel]);

  // ---------- image handling (Original = native 1:1, no resize) ----------
  const encodeImage = useCallback((img: HTMLImageElement, id: ResId) => {
    try {
      let w: number, h: number;
      const c = document.createElement("canvas");
      if (id === "original") {
        w = img.naturalWidth || img.width;
        h = img.naturalHeight || img.height;
        c.width = w; c.height = h;
        const g = c.getContext("2d")!;
        g.imageSmoothingEnabled = false;
        g.drawImage(img, 0, 0, w, h); // 1:1, no scaling, no smoothing
      } else {
        const targetW = RESOLUTIONS.find((r) => r.id === id)?.width ?? DEFAULT_WIDTH;
        const scale = targetW / (img.naturalWidth || img.width);
        w = Math.max(8, Math.min(MAX_WIDTH, Math.round(targetW)));
        h = Math.max(4, Math.min(MAX_WIDTH, Math.round((img.naturalHeight || img.height) * scale)));
        c.width = w; c.height = h;
        const g = c.getContext("2d")!;
        g.drawImage(img, 0, 0, w, h);
      }
      const d = c.getContext("2d")!.getImageData(0, 0, w, h).data;
      const data = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) {
        const lum = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
        data[i] = Math.round((lum / 255) * 15) & 15;
      }
      const chosen = chooseMode(w, h, data);
      const est = estimateSSTVms(w, h, chosen.mode, chosen.rle.totalBits);
      setPixels({ width: w, height: h, data, mode: chosen.mode, estMs: est });
      const modeNote = chosen.mode === MODE_RLE ? "RLE compressed" : "raw";
      if (id === "original") {
        setStatusText(`${w}×${h} original · no resize · ${modeNote} · ~${formatDuration(est)} to send — full size takes very long by air`);
      } else {
        setStatusText(`${w}×${h} · SSTV Robot36 mono · ${modeNote} · ~${formatDuration(est)} to send`);
      }
    } catch {
      setStatus("error");
      setStatusText("Image too large to process on this phone — try a smaller photo.");
    }
  }, []);

  const onFile = useCallback((f: File | undefined) => {
    if (!f) return;
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = () => {
      setSrcImg(img);
      encodeImage(img, resId);
    };
    img.onerror = () => setStatusText("Could not read that image.");
    img.src = url;
  }, [resId, encodeImage]);

  useEffect(() => {
    if (!srcImg) return;
    encodeImage(srcImg, resId);
  }, [resId]); // eslint-disable-line react-hooks/exhaustive-deps

  // ----- canvas sizing (DPR capped 1.5, full-page scope) -----
  useEffect(() => {
    if (screen !== "listen") return;
    const scope = canvasRef.current;
    const wrap = scopeWrapRef.current;
    const wave = waveRef.current;
    const meter = levelsRef.current;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const fit = () => {
      if (scope && wrap) {
        const r = wrap.getBoundingClientRect();
        const w = Math.max(1, Math.round(r.width * dpr));
        const h = Math.max(1, Math.round(r.height * dpr));
        if (scope.width !== w || scope.height !== h) { scope.width = w; scope.height = h; }
      }
      if (wave) {
        const r = wave.getBoundingClientRect();
        const w = Math.max(1, Math.round(r.width * dpr));
        if (w > 1 && wave.width !== w) wave.width = w;
        const h = Math.max(1, Math.round(64 * dpr));
        if (wave.height !== h) wave.height = h;
      }
      if (meter) {
        const w = Math.max(1, Math.round(20 * dpr));
        const h = Math.max(1, Math.round(64 * dpr));
        if (meter.width !== w) meter.width = w;
        if (meter.height !== h) meter.height = h;
      }
      drawLevelsFlat();
      drawWave();
      if (rxOffRef.current) blitRx();
    };
    fit();
    const ro = new ResizeObserver(fit);
    if (wrap) ro.observe(wrap);
    if (wave) ro.observe(wave);
    return () => ro.disconnect();
  }, [screen, blitRx]);

  useEffect(() => () => { stopSend(); stopListen(); }, [stopSend, stopListen]);

  const goStart = () => { stopSend(); stopListen(); setScreen("start"); setStatus("idle"); setStatusText("Choose Sender or Receiver."); };

  const rxTitle = status === "error" ? "Error" : status === "done" ? "Robot36 · Done" : (status === "data" || status === "vis" || status === "header" || status === "leader") ? "Robot36" : "Listening";
  const resDef = RESOLUTIONS.find((r) => r.id === resId);

  return (
    <div className={screen === "listen" ? "wrap rxWrap" : "wrap"}>
      {screen !== "listen" && (
        <header>
          <div className="eyebrow">PixEcho</div>
          <h1>Picture to<br />sound to picture.</h1>
          <p className="sub">Two phones. One shows an image. The other draws it live from the tones.</p>
        </header>
      )}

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
              <small>Pure SSTV decoder. Point it at the sender phone and watch the image draw itself, row by row, top to bottom.</small>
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
            <small>JPG or PNG · Original sends the full photo with no resize at all; the other sizes shrink it so it can travel through the air</small>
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
              {resId === "original"
                ? pixels ? `${pixels.width}×${pixels.height}px full size · no resize · ~${formatDuration(pixels.estMs)} to send — very long by air` : "Full original — no resize · exact size shown after upload · takes very long by air"
                : pixels
                  ? `${pixels.width}×${pixels.height}px · ~${formatDuration(pixels.estMs)} to send · first row in ~1s`
                  : `${resDef?.width ?? ""}px wide · ${resId === "small" ? "fastest, smallest" : resId === "medium" ? "balanced" : resId === "large" ? "sharper, slower" : "sharpest scaled, slowest"}`}
            </div>
          </div>
          {pixels && (
            <>
              <div className="tinyWrap">
                <div className="fieldLabel">YOUR IMAGE — PIXELS</div>
                <canvas ref={canvasRef} width={480} height={300} className="soundwave" />
                <figcaption>{pixels.width}×{pixels.height} · 16 gray levels{resId === "original" ? " · original 1:1" : ""}</figcaption>
              </div>
              <div className="tinyWrap">
                <div className="fieldLabel">SOUNDWAVE — SSTV TONES OUT</div>
                <canvas ref={waveRef} width={480} height={120} className="soundwave" />
                <figcaption>Plays as tones when you press Play</figcaption>
              </div>
              <div className="progress"><div ref={progressBarRef} style={{ width: "0%", height: "100%", background: "#fff" }} /></div>
              <div className="status playing"><span className="dot" /><span>{statusText}<span ref={elapsedRef} /></span></div>
              {status === "playing"
                ? <button className="primary stop" onClick={stopSend}><StopIcon /> Stop</button>
                : <button className="primary" onClick={playSend}><PlayIcon /> Play SSTV tones</button>}
              <p className="note">Original = your exact photo size, untouched — but SSTV is slow, so a big photo takes many minutes by air. First rows appear in ~1s at any size.</p>
            </>
          )}
          {!pixels && (
            <div className="status"><span className="dot" /><span>{statusText}</span></div>
          )}
          <p className="note">Frequencies: 1100 Hz = 0 · 1500 Hz = 1 · 1200 Hz = sync/leader · 1900 Hz = VIS · 2300 Hz = end. Monochrome (SSTV Y) — spatial resolution is untouched in Original.</p>
        </div>
      )}

      {screen === "listen" && (
        <div className="rx">
          <div className="rxTop">
            <button className="rxIconBtn" onClick={goStart} aria-label="Back"><BackIcon /></button>
            <span className="rxTitle">{rxTitle}{rxLabel ? ` · ${rxLabel}` : ""}</span>
            <span className="rxDot" data-on={isListening} />
          </div>
          <div className="rxScopeWrap" ref={scopeWrapRef}>
            <canvas ref={canvasRef} className="rxScope" />
            {/* Idle = honest black. Everything on screen below moves ONLY when live mic samples arrive. */}
            {!rxHasImage && <div className="rxHint">Meter low? Move closer · volume up · quiet room</div>}
            <div className="rxDebug"><span ref={debugRef}>VIS — · rows 0 · last quiet</span></div>
            {/* Robot36 layout: thin waterfall strip pinned to the scope's bottom edge;
                the scope itself is the whole page. Meter rides the strip's right edge. */}
            <div className="rxStrip">
              <canvas ref={waveRef} className="rxWave" />
              <canvas ref={levelsRef} className="rxMeter" />
            </div>
            <div className="rxControls">
              <button className="rxIconBtn rxMain" onClick={isListening ? stopListen : () => void startListen()} aria-label={isListening ? "Stop listening" : "Start listening"}>
                {isListening ? <StopIcon /> : <MicIcon />}
              </button>
              <button className="rxIconBtn" onClick={saveRx} disabled={!rxHasImage} aria-label="Save image"><SaveIcon /></button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
