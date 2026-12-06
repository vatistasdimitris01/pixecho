import { useCallback, useEffect, useRef, useState } from "react";
import "./App.css";
import {
  DEFAULT_WIDTH,
  PIXEL_MS,
  isSyncFreq,
  levelForFreq,
  buildToneSequence,
  sequenceDurationMs,
} from "./audio";

type Screen = "start" | "send" | "listen";
type Status = "idle" | "listening" | "sync" | "receiving" | "done" | "error" | "playing";

export default function App() {
  const [screen, setScreen] = useState<Screen>("start");
  const [status, setStatus] = useState<Status>("idle");
  const [statusText, setStatusText] = useState("Choose Sender or Receiver.");
  const [imgURL, setImgURL] = useState<string>("");
  const [pixels, setPixels] = useState<{ width: number; height: number; data: Uint8Array } | null>(null);
  const [progress, setProgress] = useState(0);
  const [elapsed, setElapsed] = useState<string>("");

  const sendCtxRef = useRef<AudioContext | null>(null);
  const sendNodesRef = useRef<{ osc: OscillatorNode; gain: GainNode } | null>(null);
  const sendTimerRef = useRef<number | null>(null);
  const sendStartRef = useRef(0);

  const listenCtxRef = useRef<AudioContext | null>(null);
  const listenStreamRef = useRef<MediaStream | null>(null);
  const listenAnalyserRef = useRef<AnalyserNode | null>(null);
  const listenTimerRef = useRef<number | null>(null);
  const waveRafRef = useRef<number>(0);
  const decodeRef = useRef({
    state: "waiting" as "waiting" | "header" | "data",
    syncSamples: 0,
    header: [] as number[],
    headerSamples: 0,
    width: 0,
    height: 0,
    cs: 0,
    row: 0,
    col: 0,
    expectSync: true,
    syncSamplesData: 0,
    pixelSamples: 0,
    pixelBuffer: [] as number[],
    received: 0,
    startAt: 0,
  });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const waveRef = useRef<HTMLCanvasElement | null>(null);
  const tinyCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const c = tinyCanvasRef.current;
    if (!c || !pixels) return;
    c.width = pixels.width;
    c.height = pixels.height;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(pixels.width, pixels.height);
    for (let i = 0; i < pixels.data.length; i++) {
      const g = Math.round((pixels.data[i] / 15) * 255);
      img.data[i * 4] = g; img.data[i * 4 + 1] = g; img.data[i * 4 + 2] = g; img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }, [pixels]);

  const drawLive = useCallback((w: number, h: number, data: Uint8Array) => {
    const c = canvasRef.current;
    if (!c) return;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(w, h);
    for (let i = 0; i < data.length; i++) {
      const g = Math.round((data[i] / 15) * 255);
      img.data[i*4]=g; img.data[i*4+1]=g; img.data[i*4+2]=g; img.data[i*4+3]=255;
    }
    ctx.putImageData(img, 0, 0);
  }, []);

  const drawWave = useCallback(() => {
    const c = waveRef.current;
    const analyser = listenAnalyserRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const w = c.width, h = c.height;
    ctx.fillStyle = "#000";
    ctx.fillRect(0,0,w,h);
    if (!analyser) {
      // idle portal: gentle breathing rings
      const t = Date.now()/1000;
      ctx.strokeStyle = "#fff";
      ctx.globalAlpha = .9;
      for (let i=0;i<3;i++) {
        const r = 40 + i*22 + Math.sin(t*1.2 + i)*6;
        ctx.beginPath();
        ctx.arc(w/2, h/2, r, 0, Math.PI*2);
        ctx.lineWidth = i===1?3:1.5;
        ctx.stroke();
      }
      ctx.globalAlpha=1;
      return;
    }
    const freq = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(freq as any);
    const bars = 48;
    const minB = 2, maxB = Math.floor(freq.length*0.35);
    // circular bars
    const cx=w/2, cy=h/2;
    for (let i=0;i<bars;i++){
      const idx = Math.floor(minB + (i/bars)*(maxB-minB));
      const v = freq[idx]/255; // 0-1
      const ang = (i/bars)*Math.PI*2 - Math.PI/2;
      const r0 = 42 + v*34;
      const r1 = 48 + v*52;
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx+Math.cos(ang)*r0, cy+Math.sin(ang)*r0);
      ctx.lineTo(cx+Math.cos(ang)*r1, cy+Math.sin(ang)*r1);
      ctx.stroke();
    }
    // center dot pulses with level
    const avg = freq.reduce((a,b)=>a+b,0)/freq.length/255;
    ctx.fillStyle="#fff";
    ctx.beginPath(); ctx.arc(cx,cy, 8+avg*20,0,Math.PI*2); ctx.fill();
    // waveform bars at bottom inside circle? draw small line
  }, []);

  useEffect(()=>{
    if (screen!=="listen") return;
    const loop=()=>{ drawWave(); waveRafRef.current=requestAnimationFrame(loop); };
    loop();
    return ()=> cancelAnimationFrame(waveRafRef.current);
  },[screen, drawWave]);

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
      ctx.fillStyle="#000"; ctx.fillRect(0,0,w,h);
      ctx.drawImage(img,0,0,w,h);
      const imageData = ctx.getImageData(0,0,w,h);
      const data = new Uint8Array(w*h);
      for (let i=0;i<w*h;i++){
        const lum = 0.299*imageData.data[i*4]+0.587*imageData.data[i*4+1]+0.114*imageData.data[i*4+2];
        data[i]=Math.round((lum/255)*15);
      }
      setPixels({width:w,height:h,data});
      setStatusText(`Ready — ${w}×${h}`);
    };
    img.src = url;
  }, []);

  const stopSend = useCallback(() => {
    if (sendTimerRef.current) { clearTimeout(sendTimerRef.current); sendTimerRef.current=null; }
    if (sendNodesRef.current) { try{sendNodesRef.current.osc.stop();}catch{} sendNodesRef.current=null; }
    if (sendCtxRef.current) { void sendCtxRef.current.close().catch(()=>{}); sendCtxRef.current=null; }
    setStatus("idle"); setStatusText("Stopped.");
  }, []);

  const playSound = useCallback(() => {
    if (!pixels) return;
    stopSend();
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    sendCtxRef.current=ctx;
    const events = buildToneSequence(pixels.width, pixels.height, pixels.data);
    const totalMs = sequenceDurationMs(events);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value=0.12; osc.type="sine"; osc.connect(gain).connect(ctx.destination); osc.start();
    sendNodesRef.current={osc,gain};
    sendStartRef.current=performance.now();
    setStatus("playing");
    setStatusText(`Playing… ${(totalMs/1000).toFixed(1)}s`);
    let idx=0;
    const playNext=()=>{
      if(!sendNodesRef.current) return;
      if(idx>=events.length){
        const dt=performance.now()-sendStartRef.current;
        setElapsed(`Sent in ${(dt/1000).toFixed(2)}s`);
        setStatus("idle"); setStatusText("Done.");
        try{osc.stop();}catch{} return;
      }
      osc.frequency.setValueAtTime(events[idx].freq, ctx.currentTime);
      gain.gain.cancelScheduledValues(ctx.currentTime);
      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      idx++;
      sendTimerRef.current=window.setTimeout(playNext, events[idx-1].durationMs);
    };
    playNext();
  }, [pixels, stopSend]);

  const stopListen = useCallback(() => {
    if (listenTimerRef.current) { clearInterval(listenTimerRef.current); listenTimerRef.current=null; }
    if (listenStreamRef.current) { listenStreamRef.current.getTracks().forEach(t=>t.stop()); listenStreamRef.current=null; }
    if (listenCtxRef.current) { void listenCtxRef.current.close().catch(()=>{}); listenCtxRef.current=null; }
    listenAnalyserRef.current=null;
    setStatus("idle"); setStatusText("Stopped listening.");
  }, []);

  const backToStart = useCallback(()=>{ stopSend(); stopListen(); setScreen("start"); setStatusText("Choose Sender or Receiver."); },[stopSend,stopListen]);

  const startListen = useCallback(async () => {
    stopListen();
    setStatus("listening"); setStatusText("Listening… starting mic…"); setProgress(0); setElapsed("");
    decodeRef.current={state:"waiting",syncSamples:0,header:[],headerSamples:0,width:0,height:0,cs:0,row:0,col:0,expectSync:true,syncSamplesData:0,pixelSamples:0,pixelBuffer:[],received:0,startAt:0};
    drawLive(32,32,new Uint8Array(32*32));
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
      listenStreamRef.current=stream;
      const ctx=new (window.AudioContext || (window as any).webkitAudioContext)();
      listenCtxRef.current=ctx;
      const src=ctx.createMediaStreamSource(stream);
      const analyser=ctx.createAnalyser(); analyser.fftSize=2048; analyser.smoothingTimeConstant=0.2;
      src.connect(analyser); listenAnalyserRef.current=analyser;
      setStatusText("Listening… play the sound now.");
      const freqData=new Uint8Array(analyser.frequencyBinCount);
      const timeData=new Float32Array(analyser.fftSize);
      const currentData=new Uint8Array(32*32);
      let lastTick=performance.now();
      listenTimerRef.current=window.setInterval(()=>{
        if(!listenAnalyserRef.current) return;
        analyser.getByteFrequencyData(freqData as any);
        analyser.getFloatTimeDomainData(timeData as any);
        let sum=0; for(let i=0;i<timeData.length;i++) sum+=timeData[i]*timeData[i];
        const rms=Math.sqrt(sum/timeData.length); if(rms<0.005) return;
        const sr=ctx.sampleRate, binHz=sr/analyser.fftSize;
        const minBin=Math.floor(400/binHz), maxBin=Math.floor(2800/binHz);
        let peakBin=-1, peakVal=0;
        for(let i=minBin;i<maxBin;i++){ if(freqData[i]>peakVal){peakVal=freqData[i];peakBin=i;} }
        if(peakBin<0) return;
        const freq=peakBin*binHz;
        const now=performance.now(), dt=now-lastTick; lastTick=now;
        const d=decodeRef.current;
        if(d.state==="waiting"){
          if(isSyncFreq(freq)){ d.syncSamples++; if(d.syncSamples>6){ d.state="header"; d.header=[]; d.headerSamples=0; d.startAt=performance.now(); setStatus("sync"); setStatusText("Sync received — decoding…"); } } else d.syncSamples=0;
          return;
        }
        if(d.state==="header"){
          d.headerSamples+=dt;
          if(d.headerSamples>=PIXEL_MS){
            const lvl=isSyncFreq(freq)?-1:levelForFreq(freq);
            if(lvl>=0) d.header.push(lvl);
            d.headerSamples=0;
            if(d.header.length>=6){
              d.width=(d.header[0]<<4)|d.header[1]; d.height=(d.header[2]<<4)|d.header[3]; d.cs=(d.header[4]<<4)|d.header[5];
              if(d.width<1||d.width>64||d.height<1||d.height>64){ setStatus("error"); setStatusText("Header error — try again."); return; }
              d.state="data"; d.row=0; d.col=0; d.expectSync=true; d.syncSamplesData=0; d.pixelSamples=0; d.pixelBuffer=[]; d.received=0;
              drawLive(d.width,d.height,new Uint8Array(d.width*d.height));
              setStatus("receiving"); setStatusText(`Receiving ${d.width}×${d.height} — drawing live…`);
            }
          }
          return;
        }
        if(d.state==="data"){
          if(d.expectSync){ if(isSyncFreq(freq)){ d.syncSamplesData+=dt; if(d.syncSamplesData>=6){ d.expectSync=false; d.pixelSamples=0; d.pixelBuffer=[]; } } return; }
          d.pixelSamples+=dt; d.pixelBuffer.push(freq);
          if(d.pixelSamples>=PIXEL_MS){
            const avg=d.pixelBuffer.reduce((a,b)=>a+b,0)/d.pixelBuffer.length;
            const lvl=isSyncFreq(avg)?-1:levelForFreq(avg);
            if(lvl>=0){
              const idxPix=d.row*d.width+d.col;
              if(idxPix<currentData.length){
                currentData[idxPix]=lvl; d.received++;
                if(d.width&&d.height) drawLive(d.width,d.height,currentData.slice(0,d.width*d.height));
                const total=d.width*d.height;
                setProgress(Math.min(100,Math.round((d.received/total)*100)));
                if(d.received%32===0) setStatusText(`Receiving… ${d.received}/${total}`);
                d.col++;
                if(d.col>=d.width){ d.col=0; d.row++; d.expectSync=true; d.syncSamplesData=0;
                  if(d.row>=d.height){
                    const dt2=(performance.now()-d.startAt)/1000;
                    setElapsed(`Received in ${dt2.toFixed(2)}s`);
                    setStatus("done"); setStatusText("Done ✓");
                    let cs=0; for(let i=0;i<d.width*d.height;i++) cs=(cs+currentData[i])&255;
                    if(cs!==d.cs) setStatusText("Done — mostly there.");
                    if(listenTimerRef.current){ clearInterval(listenTimerRef.current); listenTimerRef.current=null; }
                  }
                }
              }
            }
            d.pixelSamples=0; d.pixelBuffer=[];
          }
        }
      },4);
    }catch(err:any){
      setStatus("error");
      setStatusText(err?.name==="NotAllowedError"?"Mic blocked — allow microphone to listen.":`Mic error: ${err?.message||"unavailable"}`);
    }
  }, [stopListen, drawLive]);

  return (
    <div className="wrap">
      <header>
        <div>
          <h1>PixEcho</h1>
          {screen==="start" && <div className="sub">Picture → sound → picture.</div>}
        </div>
      </header>

      {screen==="start" && (
        <div className="startGrid">
          <button className="choice" onClick={()=>{ setScreen("send"); setStatusText("Add an image to send."); }}>
            <span className="icon">⬆️</span>
            <b>Sender</b>
            <small>Upload image → play sound</small>
          </button>
          <button className="choice" onClick={()=>{ setScreen("listen"); setStatusText("Tap Start listening, then play sound nearby."); }}>
            <span className="icon">◉</span>
            <b>Receiver</b>
            <small>Listen → draw live</small>
          </button>
        </div>
      )}

      {screen==="send" && (
        <div className="card">
          <button className="back" onClick={backToStart}>← Back</button>
          {!imgURL ? (
            <label className="big" htmlFor="file">
              <span>⬆️</span><b>Add image</b><small>Upload or take a photo</small>
            </label>
          ) : (
            <div className="preview"><img src={imgURL} alt="Chosen"/></div>
          )}
          <input id="file" type="file" accept="image/*" capture="environment" onChange={onFile}/>
          {pixels && (
            <figure className="tinyWrap">
              <canvas ref={tinyCanvasRef} className="pixel" style={{width:96,height:96}}/>
              <figcaption>what you'll hear ({pixels.width}×{pixels.height})</figcaption>
            </figure>
          )}
          <button className={`primary ${status==="playing"?"stop":""}`} onClick={status==="playing"?stopSend:playSound} disabled={!pixels}>
            {status==="playing" ? "■ Stop" : "▶ Play sound"}
          </button>
          <div className={`status ${status==="playing"?"live":""}`}>{statusText}{elapsed?` • ${elapsed}`:""}</div>
          <div className="note">Two phones face-to-face, quiet place, volume up. 32px = fast (~5–8 seconds).</div>
        </div>
      )}

      {screen==="listen" && (
        <div className="card">
          <button className="back" onClick={backToStart}>← Back</button>
          <canvas ref={waveRef} className="portal" width={280} height={280} />
          <canvas ref={canvasRef} className="live" style={{width:320,height:320}}/>
          <div className="progress"><i style={{width:`${progress}%`}}/></div>
          <button className={`primary ${status==="listening"||status==="receiving"||status==="sync"?"stop":""}`} onClick={status==="listening"||status==="receiving"||status==="sync"?stopListen:startListen}>
            {status==="listening"||status==="receiving"||status==="sync" ? "■ Stop" : "◉ Start listening"}
          </button>
          <div className={`status ${status==="receiving"||status==="listening"?"live":""}`}>{statusText}{elapsed?` • ${elapsed}`:""}</div>
          <p className="note">Drawing starts instantly after the beep — no wait. Keep phones close and still, quiet room.</p>
        </div>
      )}
      <p className="small center">Minimal • No server • Mic only when you tap Start listening.</p>
    </div>
  );
}
