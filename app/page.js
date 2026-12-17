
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
    <div style={{fontSize:44}}>🦊</div>
    <h1>FOXY CodeLyrics</h1>
    <p className="sub">Lyrics typed as big JavaScript, word-by-word in sync. 30s clip or the <b>full song</b> — full songs render in parallel 15s chunks, then stitch in your browser.</p>
    <div className="card">
      <label>Song</label>
      <input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Shape of You by Ed Sheeran"/>
      <label>Audio link (optional — leave empty and we fetch the song for you)</label>
      <input value={audioUrl} onChange={e=>setAudioUrl(e.target.value)} placeholder="optional https://…/song.mp3"/>
      <label>…or upload audio</label>
      <input type="file" accept="audio/*" onChange={e=>setFile(e.target.files?.[0]||null)}/>
      <div className="row">
        <div><label>Mode</label>
          <select value={mode} onChange={e=>setMode(e.target.value)}>
            <option value="clip">30s clip</option><option value="full">Full song</option>
          </select></div>
        <div><label>Clip start second (optional)</label>
          <input value={start} onChange={e=>setStart(e.target.value)} placeholder="auto"/></div>
      </div>
      <button disabled={busy} onClick={go}>{busy?'Rendering…':'💻 Generate video'}</button>
      <pre>{log.join('\n')}</pre>
      {video&&<><video src={video} controls playsInline/>
        <a href={video} download="foxy-codelyrics.mp4"><button>⬇ Download MP4</button></a></>}
    </div>
    <div className="card">
      <b>API</b>
      <pre>{`POST /api/generate
{ "query": "Shape of You by Ed Sheeran",
  "audioUrl": "optional — fetched by query if omitted",
  "mode": "clip" | "full" }
→ video/mp4

Parallel flow (full songs):
POST /api/prepare  → plan + chunks[]
POST /api/chunk    → one 15s fMP4 chunk (call all in parallel, fragmented:true)
stitch locally (lib/stitchFmp4.js) — no upload, no size limit`}</pre>
    </div>
  </main>;
}
