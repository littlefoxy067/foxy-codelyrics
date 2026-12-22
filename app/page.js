
'use client';
import { useState } from 'react';
import './globals.css';
import { stitchFmp4Blob } from '../lib/stitchFmp4.js';
const CONCURRENCY=12; // parallel chunk renders
async function pool(items,fn){
  const out=new Array(items.length); let i=0;
  await Promise.all(Array.from({length:Math.min(CONCURRENCY,items.length)},async()=>{
    while(i<items.length){ const k=i++; out[k]=await fn(items[k],k); }
  }));
  return out;
}
export default function Home(){
  const [query,setQuery]=useState('Shape of You by Ed Sheeran');
  const [audioUrl,setAudioUrl]=useState('');
  const [file,setFile]=useState(null);
  const [mode,setMode]=useState('clip');
  const [start,setStart]=useState('');
  const [log,setLog]=useState([]);
  const [video,setVideo]=useState('');
  const [busy,setBusy]=useState(false);
  const say=m=>setLog(l=>[...l,m]);
  async function go(){
    setBusy(true); setVideo(''); setLog([]);
    try{
      say('🦊 waking up, matching synced lyrics to your audio…');
      let plan;
      if(file){
        const fd=new FormData(); fd.set('query',query); fd.set('mode',mode); fd.set('start',start); fd.set('audio',file);
        const r=await fetch('/api/prepare',{method:'POST',body:fd}); plan=await r.json();
        if(!r.ok) throw new Error(plan.error||'prepare failed');
      } else {
        const r=await fetch('/api/prepare',{method:'POST',headers:{'content-type':'application/json'},
          body:JSON.stringify({query,audioUrl,mode,start:start===''?null:+start})});
        plan=await r.json(); if(!r.ok) throw new Error(plan.error||'prepare failed');
      }
      say(`🎵 ${plan.title} — ${plan.artist} · ${plan.seconds}s · ${plan.chunks.length} chunk(s)${plan.clipReason&&plan.clipReason!=='chosen start'?` · 🎯 ${plan.clipReason}`:``}${plan.chorus?.length?` · chorus ×${plan.chorus.length} detected`:``}, rendering in parallel…`);
      let done=0;
      const parts=await pool(plan.chunks,async c=>{
        let last;
        for(let attempt=0;attempt<3;attempt++){ // one throttled chunk fetch must not kill the song
          try{
            let r;
            if(file){
              const fd=new FormData();
              fd.set('plan',JSON.stringify({...plan,...c,fragmented:plan.chunks.length>1}));
              fd.set('audio',file);
              r=await fetch('/api/chunk',{method:'POST',body:fd});
            } else {
              r=await fetch('/api/chunk',{method:'POST',headers:{'content-type':'application/json'},
                body:JSON.stringify({...plan,...c,audioUrl:plan.audioUrl||audioUrl,fragmented:plan.chunks.length>1})});
            }
            if(!r.ok){ const e=await r.json().catch(()=>({})); throw new Error(e.error||'chunk failed'); }
            const b=await r.blob(); if(b.size<10000) throw new Error('chunk too small');
            say(`✅ chunk ${++done}/${plan.chunks.length}`); return b;
          }catch(e){ last=e; if(attempt<2) await new Promise(r=>setTimeout(r,800*(attempt+1))); }
        }
        throw last;
      });
      let final=parts[0];
      if(parts.length>1){
        say('🧵 stitching in your browser (no upload)…');
        const abs=await Promise.all(parts.map(p=>p.arrayBuffer()));
        final=stitchFmp4Blob(abs,plan.chunks.map(c=>c.start-plan.from));
      }
      setVideo(URL.createObjectURL(final));
      say('🎬 done — download below');
    }catch(e){ say('❌ '+e.message); }
    setBusy(false);
  }
  return <main>
    <div className="top"><span className="fox">🦊</span><span><b>FOXY</b> TECH</span></div>
    <div className="hero">
      <h1>Lyrics, typed<br/>as <span className="grad">JavaScript.</span></h1>
      <p className="sub">Word-by-word, in sync with the song. Make a <b>30s clip</b> or the <b>full song</b> — full songs render in parallel, then stitch right in your browser.</p>
    </div>
    <div className="grid">
      <div className="card">
        <label>Song</label>
        <input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Shape of You by Ed Sheeran"/>
        <label>Audio link <span style={{textTransform:'none',letterSpacing:0}}>(optional — we fetch it for you)</span></label>
        <input value={audioUrl} onChange={e=>setAudioUrl(e.target.value)} placeholder="optional https://…/song.mp3"/>
        <label>…or upload audio</label>
        <input type="file" accept="audio/*" onChange={e=>setFile(e.target.files?.[0]||null)}/>
        <div className="row">
          <div><label>Mode</label>
            <div className="seg">
              <button type="button" className={mode==='clip'?'on':''} onClick={()=>setMode('clip')}>30s clip</button>
              <button type="button" className={mode==='full'?'on':''} onClick={()=>setMode('full')}>Full song</button>
            </div></div>
          {mode==='clip'&&<div><label>Clip start (sec)</label>
            <input value={start} onChange={e=>setStart(e.target.value)} placeholder="auto" inputMode="numeric"/></div>}
        </div>
        <button disabled={busy} onClick={go}>{busy?'Rendering…':'Generate video'}</button>
        <div className="log">{log.join('\n')}</div>
        {video&&<><video src={video} controls playsInline/>
          <a href={video} download="foxy-codelyrics.mp4"><button>⬇ Download MP4</button></a></>}
      </div>
      <div className="preview">
        <div className="screen">
          <div className="bar"><i/><i/><i/></div>
          <div className="code">
            <div><span className="kw">const</span> lyrics = <span className="fn">sync</span>(song);</div>
            <div><span className="dim">// typed word-by-word,</span></div>
            <div><span className="dim">// exactly when it's sung</span></div>
            <div>lyrics.<span className="fn">type</span>(<span className="str">"your favourite line"</span>)<span className="caret"/></div>
          </div>
        </div>
        <div className="pills"><span>⚡ Parallel rendering</span><span>🎯 Chorus-aware clips</span><span>🎬 MP4 download</span><span>🦊 FOXY TECH</span></div>
      </div>
    </div>
    <details className="card">
      <summary>API for developers</summary>
      <pre>{`POST /api/generate
{ "query": "Shape of You by Ed Sheeran",
  "audioUrl": "optional — fetched by query if omitted",
  "mode": "clip" | "full" }
→ video/mp4

Parallel flow (full songs):
POST /api/prepare  → plan + chunks[]
POST /api/chunk    → one 15s fMP4 chunk (call all in parallel, fragmented:true)
stitch locally (lib/stitchFmp4.js) — no upload, no size limit`}</pre>
    </details>
    <footer>🦊 FOXY TECH · videeo</footer>
  </main>;
}
