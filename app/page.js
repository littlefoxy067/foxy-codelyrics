
'use client';
import { useState } from 'react';
import './globals.css';
import { stitchFmp4Blob } from '../lib/stitchFmp4.js';
import { videeoFilename } from '../lib/videeoFilename.js';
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
  const [footer,setFooter]=useState('');
  const [steps,setSteps]=useState([]); const [info,setInfo]=useState(''); const [prog,setProg]=useState(null);
  const [video,setVideo]=useState(''); const [fileName,setFileName]=useState('Videeo.mp4');
  const [busy,setBusy]=useState(false);
  const step=(id,label,state='active')=>setSteps(l=>{const i=l.findIndex(x=>x.id===id);const n={id,label,state};return i<0?[...l,n]:l.map((x,j)=>j===i?n:x);});
  async function go(){
    setBusy(true); setVideo(''); setFileName('Videeo.mp4'); setSteps([]); setInfo(''); setProg(null);
    try{
      step('lyrics','Matching synced lyrics');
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
      step('lyrics','Synced lyrics matched','done');
      const name=videeoFilename(plan.title,plan.artist,mode); setFileName(name);
      setInfo(`${plan.title} — ${plan.artist} · ${plan.seconds}s${plan.clipReason&&plan.clipReason!=='chosen start'?` · ${plan.clipReason}`:''}${plan.chorus?.length?` · chorus ×${plan.chorus.length}`:''}`);
      // Story-compatible download (foxy 2026-12-29): browser-stitched fMP4
      // (moof boxes) plays in Chrome but Instagram story refuses it. Short
      // renders finalize server-side to regular faststart MP4 below; clips
      // too big for that upload render as ONE non-fragmented chunk instead.
      const single=plan.seconds>38&&plan.seconds<=75;
      const renderChunks=single?[{index:0,start:plan.from,seconds:plan.seconds}]:plan.chunks;
      step('render','Rendering'); setProg({done:0,total:renderChunks.length});
      let done=0;
      const renderPart=async(c,fragmented=renderChunks.length>1)=>{
        let last;
        for(let attempt=0;attempt<3;attempt++){ // one throttled chunk fetch must not kill the song
          try{
            let r;
            if(file){
              const fd=new FormData();
              fd.set('plan',JSON.stringify({...plan,...c,footer:footer.trim()||'FOXY TECH',fragmented}));
              fd.set('audio',file);
              r=await fetch('/api/chunk',{method:'POST',body:fd});
            } else {
              r=await fetch('/api/chunk',{method:'POST',headers:{'content-type':'application/json'},
                body:JSON.stringify({...plan,...c,footer:footer.trim()||'FOXY TECH',audioUrl:plan.audioUrl||audioUrl,fragmented})});
            }
            if(!r.ok){ const e=await r.json().catch(()=>({})); throw new Error(e.error||'chunk failed'); }
            const b=await r.blob(); if(b.size<10000) throw new Error('chunk too small');
            setProg({done:++done,total:renderChunks.length}); return b;
          }catch(e){ last=e; if(attempt<2) await new Promise(r=>setTimeout(r,800*(attempt+1))); }
        }
        throw last;
      };
      const parts=await pool(renderChunks,c=>renderPart(c));
      let final=parts[0];
      if(parts.length>1){
        step('render','Rendering','done'); step('stitch','Finalizing MP4');
        const total=parts.reduce((a,p)=>a+p.size,0);
        if(total<=4200000){ // Vercel request-body limit; server remuxes to faststart
          const fd=new FormData();
          parts.forEach((p,i)=>fd.append('chunks',p,`chunk${i}.mp4`));
          fd.set('offsets',JSON.stringify(renderChunks.map(c=>c.start-plan.from)));
          fd.set('title',plan.title); fd.set('artist',plan.artist); fd.set('mode',mode);
          const r=await fetch('/api/stitch',{method:'POST',body:fd});
          if(!r.ok){ const e=await r.json().catch(()=>({})); throw new Error(e.error||'finalize failed'); }
          final=await r.blob();
        } else if(plan.seconds<=75){
          // Unexpectedly large clip: one non-fragmented render beats a
          // fragmented download Instagram story will refuse.
          final=await renderPart({index:0,start:plan.from,seconds:plan.seconds},false);
        } else {
          // Long full songs exceed the finalize upload limit; browser stitch
          // keeps the download working (fragmented, not story-compatible).
          const abs=await Promise.all(parts.map(p=>p.arrayBuffer()));
          final=stitchFmp4Blob(abs,renderChunks.map(c=>c.start-plan.from));
        }
      }
      step('render','Rendering','done'); step('stitch','Finalizing MP4','done');
      // Named File so save-as keeps the song name where the browser honours it;
      // Chrome's native ⋮ download ignores blob names (UUID), so it's hidden below.
      setVideo(URL.createObjectURL(new File([final],name,{type:'video/mp4'}))); step('done','Done — download below','done');
    }catch(e){ step('error',e.message,'error'); }
    setBusy(false);
  }
  return <main>
    <div className="top"><span className="fox">🦊</span><span><b>FOXY</b> TECH</span></div>
    <div className="hero">
      <h1>Lyrics, typed<br/>as <span className="grad">JavaScript.</span></h1>
      <p className="sub">Word-by-word, in sync with the song. Make a <b>clip of the part everyone replays</b> or the <b>full song</b> — full songs render in parallel, then finalize as a story-ready MP4.</p>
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
              <button type="button" className={mode==='clip'?'on':''} onClick={()=>setMode('clip')}>Clip</button>
              <button type="button" className={mode==='full'?'on':''} onClick={()=>setMode('full')}>Full song</button>
            </div></div>
          {mode==='clip'&&<div><label>Clip start (sec)</label>
            <input value={start} onChange={e=>setStart(e.target.value)} placeholder="auto" inputMode="numeric"/></div>}
        </div>
        <label>Video footer <span style={{textTransform:'none',letterSpacing:0}}>(optional — your name/brand)</span></label>
        <input value={footer} onChange={e=>setFooter(e.target.value)} placeholder="FOXY TECH" maxLength={24}/>
        <button disabled={busy} onClick={go}>{busy?'Rendering…':'Generate video'}</button>
        {steps.length>0&&<div className="steps">{info&&<div className="sinfo">{info}</div>}{steps.map(x=><div key={x.id} className={'srow '+x.state}><span className="sdot">{x.state==='done'?'✓':x.state==='error'?'✕':''}</span><span>{x.label}{x.id==='render'&&prog?` ${prog.done}/${prog.total}`:''}</span></div>)}{prog&&<div className="sbar"><i style={{width:(prog.total?prog.done/prog.total*100:0)+'%'}}/></div>}</div>}
        {video&&<><video src={video} controls playsInline controlsList="nodownload"/>
          <a href={video} download={fileName}><button>⬇ Download MP4</button></a></>}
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
        <div className="pills"><span>⚡ Parallel rendering</span><span>🔥 Most-replayed clips</span><span>🎬 MP4 download</span><span>🦊 FOXY TECH</span></div>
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
POST /api/stitch     → chunks + offsets, returns regular faststart MP4\n(browser stitch is only a fallback for long full songs)`}</pre>
    </details>
    <footer>🦊 FOXY TECH · videeo</footer>
  </main>;
}
