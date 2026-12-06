import { useCallback, useEffect, useRef, useState } from "react";
import "./App.css";
import {
  CANDIDATE_FREQS,
  DEFAULT_WIDTH,
  PIXEL_MS,
  SYNC_DETECT_MS,
  isSyncFreq,
  levelForFreq,
  buildToneSequence,
  sequenceDurationMs,
  parseHeaderNibbles,
} from "./audio";

type Screen = "start" | "send" | "listen";
type Status = "idle" | "listening" | "sync" | "receiving" | "done" | "error" | "playing";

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

export default function App() {
  const [screen, setScreen] = useState<Screen>("start");
  const [status, setStatus] = useState<Status>("idle");
  const [statusText, setStatusText] = useState("Choose Sender or Receiver.");
  const [imgURL, setImgURL] = useState<string>("");
  const [pixels, setPixels] = useState<{ width: number; height: number; data: Uint8Array } | null>(null);
  const [progress, setProgress] = useState(0);
  const [elapsed, setElapsed] = useState("");

  const sendCtxRef = useRef<AudioContext | null>(null);
  const sendNodesRef = useRef<{ osc: OscillatorNode; gain: GainNode } | null>(null);
  const sendTimerRef = useRef<number | null>(null);
  const sendStartRef = useRef(0);

  const listenCtxRef = useRef<AudioContext | null>(null);
  const listenStreamRef = useRef<MediaStream | null>(null);
  const listenAnalyserRef = useRef<AnalyserNode | null>(null);
  const listenTimerRef = useRef<number | null>(null);
  const orbRafRef = useRef<number>(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const orbRef = useRef<HTMLCanvasElement | null>(null);
  const soundwaveRef = useRef<HTMLCanvasElement | null>(null);

  const decodeRef = useRef({
    state: "waiting" as "waiting" | "header" | "data",
    syncAcc: 0,
    header: [] as number[],
    headerArmed: false,
    pixAcc: 0,
    width: 0,
    height: 0,
    cs: 0,
    row: 0,
    col: 0,
    expectSync: true,
    syncInDataAcc: 0,
    received: 0,
    startAt: 0,
    lastTick: 0,
  });
  const currentDataRef = useRef<Uint8Array>(new Uint8Array(32 * 32));
  const listeningRef = useRef(false);

  // Draw an image as soundwave bars (one vertical bar per pixel, per row raster).
  const drawAsSoundwave = useCallback((canvas: HTMLCanvasElement | null, w: number, h: number, data: Uint8Array) => {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const W = canvas.width;
    const H = canvas.height;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    const cellW = W / w;
    const cellH = H / h;
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = 1;
    for (let y = 0; y < h; y++) {
      const cy = (y + 0.5) * cellH;
      ctx.beginPath();
      ctx.moveTo(0, cy);
      ctx.lineTo(W, cy);
      ctx.stroke();
    }
    ctx.fillStyle = "#fff";
    for (let i = 0; i < data.length; i++) {
      const x = i % w;
      const y = Math.floor(i / w);
      const amp = data[i] / 15;
      const cy = (y + 0.5) * cellH;
      const bh = Math.max(2, amp * (cellH - 4));
      const bx = x * cellW + cellW / 2 - Math.max(1, cellW * 0.18);
      ctx.fillRect(bx, cy - bh / 2, Math.max(2, cellW * 0.36), bh);
    }
  }, []);

  useEffect(() => {
    if (!pixels) return;
    drawAsSoundwave(soundwaveRef.current, pixels.width, pixels.height, pixels.data);
  }, [pixels, drawAsSoundwave, screen]);

  const drawLive = useCallback(
    (w: number, h: number, data: Uint8Array) => {
      drawAsSoundwave(canvasRef.current, w, h, data);
    },
    [drawAsSoundwave]
  );

  // Orb: static when idle, pulses ONLY from real mic level / decoded tone when listening.
  const drawOrb = useCallback(() => {
    const c = orbRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const W = c.width;
    const H = c.height;
    const cx = W / 2;
    const cy = H / 2;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);

    const analyser = listenAnalyserRef.current;
    if (!analyser || !listeningRef.current) {
      // Static clean orb (no idle animation)
      ctx.strokeStyle = "rgba(255,255,255,0.85)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 64, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,0.25)";
      ctx.beginPath();
      ctx.arc(cx, cy, 12, 0, Math.PI * 2);
      ctx.fill();
      return;
    }

    const freq = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(freq as any);
    const time = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(time as any);
    let sum = 0;
    for (let i = 0; i < time.length; i++) sum += time[i] * time[i];
    const rms = Math.sqrt(sum / time.length);
    const amp = Math.min(1, rms * 6);

    // dominant candidate tone (real)
    const binHz = analyser.context.sampleRate / analyser.fftSize;
    let best = -1;
    let bestVal = 0;
    for (let i = 0; i < CANDIDATE_FREQS.length; i++) {
      const bin = Math.round(CANDIDATE_FREQS[i] / binHz);
      const v = Math.max(freq[Math.max(0, bin - 1)] || 0, freq[bin] || 0, freq[Math.min(freq.length - 1, bin + 1)] || 0);
      if (v > bestVal) { bestVal = v; best = i; }
    }
    const levelNorm = best >= 0 && best < 16 ? best / 15 : best === 16 ? 1 : 0;
    const hasTone = bestVal > 18;

    // outer ring radius driven by real amplitude
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 52 + amp * 34, 0, Math.PI * 2);
    ctx.stroke();

    // inner dot size driven by real tone level (sync = max)
    ctx.fillStyle = hasTone ? "#fff" : "rgba(255,255,255,0.3)";
    ctx.beginPath();
    ctx.arc(cx, cy, 8 + (hasTone ? levelNorm * 20 : 0), 0, Math.PI * 2);
    ctx.fill();
  }, []);

  useEffect(() => {
    if (screen !== "listen") return;
    drawOrb();
    const loop = () => {
      drawOrb();
      orbRafRef.current = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(orbRafRef.current);
  }, [screen, drawOrb]);

  const onFile = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    setImgURL(url);
    const img = new Image();
    img.onload = () => {
      const w = DEFAULT_WIDTH;
      const h = Math.max(1, Math.min(32, Math.round(img.height * (w / img.width))));
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.fillStyle = "#000"; ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const imageData = ctx.getImageData(0, 0, w, h);
      const data = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) {
        const lum = 0.299 * imageData.data[i * 4] + 0.587 * imageData.data[i * 4 + 1] + 0.114 * imageData.data[i * 4 + 2];
        data[i] = Math.round((lum / 255) * 15);
      }
      setPixels({ width: w, height: h, data });
      setStatusText(`Ready — ${w}×${h}`);
    };
    img.src = url;
  }, []);

  const stopSend = useCallback(() => {
    if (sendTimerRef.current) { clearTimeout(sendTimerRef.current); sendTimerRef.current = null; }
    if (sendNodesRef.current) { try { sendNodesRef.current.osc.stop(); } catch {} sendNodesRef.current = null; }
    if (sendCtxRef.current) { void sendCtxRef.current.close().catch(() => {}); sendCtxRef.current = null; }
    setStatus("idle");
    setStatusText("Stopped.");
  }, []);

  const playSound = useCallback(() => {
    if (!pixels) return;
    stopSend();
    const ctx = newAudioContext();
    void ctx.resume().catch(() => {});
    sendCtxRef.current = ctx;
    const events = buildToneSequence(pixels.width, pixels.height, pixels.data);
    const totalMs = sequenceDurationMs(events);

    // Precise scheduling on the audio clock (setTimeout drift broke the old receiver)
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.connect(gain).connect(ctx.destination);
    const base = ctx.currentTime + 0.06;
    let offset = 0;
    for (const ev of events) {
      osc.frequency.setValueAtTime(ev.freq, base + offset / 1000);
      offset += ev.durationMs;
    }
    gain.gain.setValueAtTime(0.0001, base);
    gain.gain.exponentialRampToValueAtTime(0.18, base + 0.004);
    gain.gain.setValueAtTime(0.18, base + totalMs / 1000 - 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, base + totalMs / 1000);
    osc.start(base);
    osc.stop(base + totalMs / 1000 + 0.05);
    sendNodesRef.current = { osc, gain };
    sendStartRef.current = performance.now();
    setStatus("playing");
    setStatusText(`Playing… ${(totalMs / 1000).toFixed(1)}s`);
    const started = performance.now();
    sendTimerRef.current = window.setTimeout(() => {
      const dt = performance.now() - started;
      setElapsed(`Sent in ${(dt / 1000).toFixed(2)}s`);
      setStatus("idle");
      setStatusText("Done.");
      if (sendNodesRef.current) { try { sendNodesRef.current.osc.stop(); } catch {} sendNodesRef.current = null; }
    }, totalMs + 120);
  }, [pixels, stopSend]);

  const stopListen = useCallback(() => {
    listeningRef.current = false;
    if (listenTimerRef.current) { clearInterval(listenTimerRef.current); listenTimerRef.current = null; }
    if (listenStreamRef.current) { listenStreamRef.current.getTracks().forEach((t) => t.stop()); listenStreamRef.current = null; }
    if (listenCtxRef.current) { void listenCtxRef.current.close().catch(() => {}); listenCtxRef.current = null; }
    listenAnalyserRef.current = null;
    cancelAnimationFrame(orbRafRef.current);
    setStatus("idle");
    setStatusText("Stopped listening.");
  }, []);

  const backToStart = useCallback(() => {
    stopSend(); stopListen(); setScreen("start"); setStatusText("Choose Sender or Receiver.");
  }, [stopSend, stopListen]);

  const startListen = useCallback(async () => {
    stopListen();
    setStatus("listening"); setStatusText("Listening… starting mic…"); setProgress(0); setElapsed("");
    const d = decodeRef.current;
    d.state = "waiting"; d.syncAcc = 0; d.header = []; d.headerArmed = false; d.pixAcc = 0;
    d.width = 0; d.height = 0; d.cs = 0; d.row = 0; d.col = 0; d.expectSync = true; d.syncInDataAcc = 0;
    d.received = 0; d.startAt = 0; d.lastTick = performance.now();
    currentDataRef.current = new Uint8Array(32 * 32);
    // blank soundwave canvas ready
    requestAnimationFrame(() => drawLive(32, 32, new Uint8Array(32 * 32)));
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      listenStreamRef.current = stream;
      const ctx = newAudioContext();
      void ctx.resume().catch(() => {});
      listenCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.15;
      src.connect(analyser);
      listenAnalyserRef.current = analyser;
      listeningRef.current = true;
      setStatusText("Listening… play the sound now.");
      d.lastTick = performance.now();

      const freqData = new Uint8Array(analyser.frequencyBinCount);
      const timeData = new Float32Array(analyser.fftSize);

      listenTimerRef.current = window.setInterval(() => {
        if (!listeningRef.current || !listenAnalyserRef.current) return;
        analyser.getByteFrequencyData(freqData as any);
        analyser.getFloatTimeDomainData(timeData as any);
        let sum = 0;
        for (let i = 0; i < timeData.length; i++) sum += timeData[i] * timeData[i];
        const rms = Math.sqrt(sum / timeData.length);

        // Candidate-frequency detection (only our 17 tones matter) — robust vs noise
        const binHz = ctx.sampleRate / analyser.fftSize;
        let bestIdx = -1;
        let bestVal = 0;
        for (let i = 0; i < CANDIDATE_FREQS.length; i++) {
          const bin = Math.round(CANDIDATE_FREQS[i] / binHz);
          const v = Math.max(
            freqData[Math.max(0, bin - 1)] || 0,
            freqData[bin] || 0,
            freqData[Math.min(freqData.length - 1, bin + 1)] || 0
          );
          if (v > bestVal) { bestVal = v; bestIdx = i; }
        }

        const now = performance.now();
        // silence / too quiet: freeze (don't advance timers), waiting resets sync
        if (rms < 0.002 || bestVal < 12 || bestIdx < 0) {
          if (d.state === "waiting") d.syncAcc = 0;
          d.lastTick = now;
          return;
        }

        let dt = now - d.lastTick;
        if (dt < 0) dt = 0;
        if (dt > 80) dt = 80;
        d.lastTick = now;
        const freq = CANDIDATE_FREQS[bestIdx];
        const sync = isSyncFreq(freq);

        if (d.state === "waiting") {
          if (sync) {
            d.syncAcc += dt;
            if (d.syncAcc >= SYNC_DETECT_MS) {
              d.state = "header"; d.header = []; d.headerArmed = false; d.pixAcc = 0; d.syncAcc = 0;
              setStatus("sync"); setStatusText("Sync received — reading header…");
            }
          } else d.syncAcc = 0;
          return;
        }

        if (d.state === "header") {
          if (!d.headerArmed) {
            if (!sync) { d.headerArmed = true; d.pixAcc = 0; }
            return;
          }
          d.pixAcc += dt;
          while (d.pixAcc >= PIXEL_MS) {
            d.pixAcc -= PIXEL_MS;
            if (sync) continue; // stray sync bucket (e.g. between header passes) — skip nibble
            d.header.push(levelForFreq(freq));
            if (d.header.length >= 6) {
              const parsed = parseHeaderNibbles(d.header.slice(0, 6));
              if (parsed) {
                d.width = parsed.width; d.height = parsed.height; d.cs = parsed.checksum;
                d.state = "data"; d.row = 0; d.col = 0; d.expectSync = true; d.syncInDataAcc = 0;
                d.pixAcc = 0; d.received = 0; d.startAt = performance.now();
                currentDataRef.current = new Uint8Array(d.width * d.height);
                drawLive(d.width, d.height, currentDataRef.current);
                setStatus("receiving"); setStatusText(`Receiving ${d.width}×${d.height} — drawing live…`);
              } else {
                // Robust retry: back to waiting, keep the mic open (don't hard-error / hang)
                d.state = "waiting"; d.syncAcc = 0; d.header = []; d.headerArmed = false; d.pixAcc = 0;
                setStatus("listening"); setStatusText("Header missed — still listening, play again.");
              }
              break;
            }
          }
          return;
        }

        if (d.state === "data") {
          // Long sync => new frame (replay)
          if (sync) {
            d.syncInDataAcc += dt;
            if (d.syncInDataAcc >= SYNC_DETECT_MS) {
              d.state = "header"; d.header = []; d.headerArmed = false; d.pixAcc = 0; d.syncInDataAcc = 0;
              setStatus("sync"); setStatusText("New sync — reading header…");
              return;
            }
            if (d.expectSync) return; // short row sync — wait for it to end
            // mid-row sync = row boundary
            d.row++; d.col = 0; d.expectSync = true; d.pixAcc = 0;
            if (d.row >= d.height) {
              // finished (tolerate early sync at end)
              const dt2 = (performance.now() - d.startAt) / 1000;
              setElapsed(`Received in ${dt2.toFixed(2)}s`);
              setStatus("done"); setStatusText("Done ✓");
              let cs = 0;
              for (let i = 0; i < d.width * d.height; i++) cs = (cs + currentDataRef.current[i]) & 255;
              if (cs !== d.cs) setStatusText("Done — mostly there.");
              listeningRef.current = false;
              if (listenTimerRef.current) { clearInterval(listenTimerRef.current); listenTimerRef.current = null; }
              if (listenStreamRef.current) { listenStreamRef.current.getTracks().forEach((t) => t.stop()); listenStreamRef.current = null; }
            }
            return;
          }
          d.syncInDataAcc = 0;
          if (d.expectSync) {
            d.expectSync = false;
            d.pixAcc = 0;
            return;
          }
          d.pixAcc += dt;
          while (d.pixAcc >= PIXEL_MS) {
            d.pixAcc -= PIXEL_MS;
            const lvl = levelForFreq(freq);
            const idxPix = d.row * d.width + d.col;
            if (idxPix < currentDataRef.current.length) {
              currentDataRef.current[idxPix] = lvl;
              d.received++;
              drawLive(d.width, d.height, currentDataRef.current);
              const total = d.width * d.height;
              setProgress(Math.min(100, Math.round((d.received / total) * 100)));
              if (d.received % 32 === 0) setStatusText(`Receiving… ${d.received}/${total}`);
              d.col++;
              if (d.col >= d.width) {
                d.col = 0; d.row++;
                if (d.row >= d.height) {
                  const dt2 = (performance.now() - d.startAt) / 1000;
                  setElapsed(`Received in ${dt2.toFixed(2)}s`);
                  setStatus("done"); setStatusText("Done ✓");
                  let cs = 0;
                  for (let i = 0; i < d.width * d.height; i++) cs = (cs + currentDataRef.current[i]) & 255;
                  if (cs !== d.cs) setStatusText("Done — mostly there.");
                  listeningRef.current = false;
                  if (listenTimerRef.current) { clearInterval(listenTimerRef.current); listenTimerRef.current = null; }
                  if (listenStreamRef.current) { listenStreamRef.current.getTracks().forEach((t) => t.stop()); listenStreamRef.current = null; }
                  return;
                }
                d.expectSync = true; d.pixAcc = 0;
                break;
              }
            }
          }
        }
      }, 5);
    } catch (err: any) {
      setStatus("error");
      setStatusText(err?.name === "NotAllowedError" ? "Mic blocked — allow microphone to listen." : `Mic error: ${err?.message || "unavailable"}`);
    }
  }, [stopListen, drawLive]);

  return (
    <div className="wrap">
      <header>
        <div>
          <h1>PixEcho</h1>
          {screen === "start" && <div className="sub">Picture → sound → picture.</div>}
        </div>
      </header>

      {screen === "start" && (
        <div className="startGrid">
          <button className="choice" onClick={() => { setScreen("send"); setStatusText("Add an image to send."); }}>
            <span className="index">01 — Send</span>
            <span className="row"><b>Sender</b><ArrowRightIcon /></span>
            <small>Upload an image and play it as soundwaves.</small>
          </button>
          <button className="choice" onClick={() => { setScreen("listen"); setStatusText("Tap Start listening, then play sound nearby."); }}>
            <span className="index">02 — Receive</span>
            <span className="row"><b>Receiver</b><ArrowRightIcon /></span>
            <small>Listen and watch the picture draw itself, live.</small>
          </button>
        </div>
      )}

      {screen === "send" && (
        <div className="card">
          <button className="back" onClick={backToStart}>← Start</button>
          {!imgURL ? (
            <label className="big" htmlFor="file">
              <ArrowUpIcon /><b>Add image</b><small>Upload or take a photo.<br/>It is turned into soundwaves.</small>
            </label>
          ) : (
            <div className="preview"><img src={imgURL} alt="Chosen" /></div>
          )}
          <input id="file" type="file" accept="image/*" capture="environment" onChange={onFile} />
          {pixels && (
            <figure className="tinyWrap">
              <canvas ref={soundwaveRef} width={640} height={400} className="soundwave" />
              <figcaption>Your image, as soundwaves</figcaption>
            </figure>
          )}
          <button className={`primary ${status === "playing" ? "stop" : ""}`} onClick={status === "playing" ? stopSend : playSound} disabled={!pixels}>
            {status === "playing" ? <StopIcon /> : <PlayIcon />} {status === "playing" ? "Stop" : "Play sound"}
          </button>
          <div className={`status ${status === "playing" ? "playing" : ""}`}><span className="dot" />{statusText}{elapsed ? ` • ${elapsed}` : ""}</div>
          <div className="note">Two phones face-to-face, quiet place, volume up. 32px = fast (~10–15 seconds).</div>
        </div>
      )}

      {screen === "listen" && (
        <div className="card">
          <button className="back" onClick={backToStart}>← Start</button>
          <canvas ref={orbRef} className="orb" width={220} height={220} />
          <canvas ref={canvasRef} width={640} height={400} className="live" />
          <div className="progress"><i style={{ width: `${progress}%` }} /></div>
          <button className={`primary ${status === "listening" || status === "receiving" || status === "sync" ? "stop" : ""}`} onClick={status === "listening" || status === "receiving" || status === "sync" ? stopListen : startListen}>
            {status === "listening" || status === "receiving" || status === "sync" ? <StopIcon /> : <SignalIcon />} {status === "listening" || status === "receiving" || status === "sync" ? "Stop" : "Start listening"}
          </button>
          <div className={`status ${status === "receiving" || status === "listening" ? "live" : status === "done" ? "done" : ""}`}><span className="dot" />{statusText}{elapsed ? ` • ${elapsed}` : ""}</div>
          <p className="note">Drawing starts instantly after the beep — no wait. Keep phones close and still, quiet room. HTTPS required for mic.</p>
        </div>
      )}
      <p className="small center">PixEcho — no server. Mic only when you tap Start listening.</p>
    </div>
  );
}
