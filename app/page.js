'use client';
import { useState, useEffect, useRef } from 'react';
import './globals.css';
import { stitchFmp4Blob, defragmentBlob } from '../lib/stitchFmp4.js';
import { videeoFilename } from '../lib/videeoFilename.js';
let CONCURRENCY=1; // health-aware client pool: Solare big profile 3-wide parallel requests, Render fallback 1-wide (set from /api/health before rendering; server render queue stays serial on 1 CPU)
async function pool(items,fn){
  const out=new Array(items.length); let i=0;
  await Promise.all(Array.from({length:Math.min(CONCURRENCY,items.length)},async()=>{
    while(i<items.length){ const k=i++; out[k]=await fn(items[k],k); }
  }));
  return out;
}
export default function Home(){
  const [query,setQuery]=useState('');
  const [audioUrl,setAudioUrl]=useState('');
  const [file,setFile]=useState(null);
  const [mode,setMode]=useState('clip');
  const [start,setStart]=useState('');
  const [footer,setFooter]=useState('');
  const [steps,setSteps]=useState([]); const [info,setInfo]=useState(''); const [prog,setProg]=useState(null);
  const [video,setVideo]=useState(''); const [fileName,setFileName]=useState('Videeo.mp4');
  const [busy,setBusy]=useState(false); const [drag,setDrag]=useState(false);
  const [sugs,setSugs]=useState([]); const [sugOpen,setSugOpen]=useState(false); const [sugHi,setSugHi]=useState(-1);
  const [sugStale,setSugStale]=useState(false); const prewarmedRef=useRef(false);
  // Prewarm (foxy 2026-12-29: Music suggestions pop faster): wake the suggest
  // endpoint + catalog connections before the first keystroke, so letter one
  // does not pay cold-start. Fire-and-forget; result is only a warm cache.
  const prewarmSug=()=>{ if(prewarmedRef.current) return; prewarmedRef.current=true;
    try{ fetch('/api/suggest?q=a').then(r=>r.json()).then(d=>{
      if(Array.isArray(d.suggestions)) sugCacheRef.current.set('a',d.suggestions);
    }).catch(()=>{}); }catch{} };
  useEffect(()=>{ const t=setTimeout(prewarmSug,600); return ()=>clearTimeout(t); },[]);
  const typedRef=useRef(false); const abortRef=useRef(null);
  // Deep-link prefill (foxy 2026-12-29, extension Videeo button): ?q=Song
  // fills the search on load. Suggestions must NOT stay open (foxy screenshot
  // Ruth B. dropdown stuck): prefill is not typing, so typedRef stays false
  // and the dropdown never opens. Silently fetch suggestions once: if one
  // exactly matches (all its title+artist words appear in the messy video
  // title, e.g. "Ruth B. - Dandelions (Lyrics)"), auto-select its clean
  // fill; otherwise keep the prefilled text as-is, dropdown closed.
  useEffect(()=>{
    try{
      const q=(new URLSearchParams(window.location.search).get('q')||'').trim().slice(0,200);
      if(!q) return;
      setQuery(q);
      const norm=s=>s.toLowerCase().replace(/[’‘]/g,"'").replace(/[^a-z0-9']+/g,' ').trim();
      const qTokens=new Set(norm(q).split(' ').filter(Boolean));
      fetch('/api/suggest?q='+encodeURIComponent(q)).then(r=>r.json()).then(d=>{
        if(typedRef.current||!Array.isArray(d.suggestions)) return; // user started typing, theirs wins
        const hit=d.suggestions.find(s=>{
          const words=norm(s.title+' '+s.artist).split(' ').filter(w=>w.length>1||/[a-z0-9]/.test(w));
          return words.length&&words.every(w=>qTokens.has(w));
        });
        if(hit) setQuery(hit.fill);
      }).catch(()=>{});
    }catch{}
  },[]);
  const sugCacheRef=useRef(new Map()); const sugSeqRef=useRef(0); const prevQRef=useRef('');
  const sugWrapRef=useRef(null); const searchFocusedRef=useRef(false); const vvBaseRef=useRef(0);
  // Mobile keyboard visibility (foxy 2026-12-29): on phones the keyboard can
  // cover the suggestions, so the user never learns options exist. Gentle
  // reposition only: scroll just enough that ~3 suggestions fit above the
  // keyboard — NOT all the way to the top. Typical keyboards take ~40-45%
  // of screen height (Gboard/Samsung; iOS ~260-340pt), but visualViewport
  // gives the real visible height, so prefer that; fallback estimates the
  // keyboard at 45% of the viewport. Desktop untouched; never per keystroke.
  const positionSearch=()=>{
    const wrap=sugWrapRef.current; if(!wrap) return;
    if(!window.matchMedia('(max-width:820px)').matches) return;
    const vv=window.visualViewport;
    const vvTop=vv?vv.offsetTop:0;
    const vvH=vv?vv.height:window.innerHeight*0.55; // keyboard ≈45% fallback
    const visibleBottom=vvTop+vvH;
    const rect=wrap.getBoundingClientRect();
    const want=174; // 3 suggestion rows (54px) + padding: enough to notice
    const overflow=(rect.bottom+6+want+8)-visibleBottom;
    // Scroll only the overflow, and never push the search above 64px from
    // the visible top — gentle, not parked at the very top.
    const maxScroll=Math.max(0,rect.top-(vvTop+64));
    const delta=Math.max(0,Math.min(overflow,maxScroll));
    if(delta>8){
      const reduced=window.matchMedia('(prefers-reduced-motion:reduce)').matches;
      window.scrollBy({top:delta,behavior:reduced?'auto':'smooth'});
    }
    // Cap dropdown to visible space under the search bar (above keyboard):
    // 3 rows when space allows, at least 1, never taller than desktop 282px.
    const spaceBelow=visibleBottom-(rect.bottom+6)-8+delta;
    const cap=Math.max(66,Math.min(282,Math.floor(spaceBelow)));
    wrap.style.setProperty('--sug-max',cap+'px');
  };
  useEffect(()=>{
    const vv=window.visualViewport; if(!vv) return;
    vvBaseRef.current=Math.max(vvBaseRef.current,vv.height);
    const onResize=()=>{
      if(!searchFocusedRef.current){ vvBaseRef.current=Math.max(vvBaseRef.current,vv.height); return; }
      // Keyboard opened if visible height shrank a lot vs the no-keyboard base.
      if(vvBaseRef.current-vv.height>80) positionSearch();
    };
    vv.addEventListener('resize',onResize);
    return ()=>vv.removeEventListener('resize',onResize);
  },[]);
  // Song autocomplete, letter by letter (foxy 2026-12-29): 60ms debounce,
  // min 1 char, client prefix cache, previous list stays visible (instantly
  // narrowed) while the next letter loads. Optional tap; free typing wins.
  useEffect(()=>{
    if(!typedRef.current) return;
    const q=query.trim().replace(/\s+/g,' ');
    if(q.length<1){ setSugs([]); setSugOpen(false); prevQRef.current=''; return; }
    const key=q.toLowerCase();
    const cached=sugCacheRef.current.get(key);
    if(cached){ setSugs(cached); setSugOpen(cached.length>0); setSugHi(-1); setSugStale(false); prevQRef.current=key; return; }
    // Instant narrowing (like Foxy Music): filter the longest cached prefix
    // of this query — or what is already on screen — right now, token by
    // token, no waiting for the network. Never blank: if nothing narrows,
    // keep the previous list visible, slightly dimmed, until fresh arrives.
    let base=null;
    for(const [k,v] of sugCacheRef.current){ if(key.startsWith(k)&&v.length&&(!base||k.length>base[0].length)) base=[k,v]; }
    const tokens=key.split(' ').filter(Boolean);
    const narrow=list=>list.filter(s=>{ const hay=(s.title+' '+s.artist).toLowerCase().replace(/[’‘]/g,"'");
      return tokens.every(t=>hay.includes(t)); });
    if(base){ const n=narrow(base[1]); if(n.length){ setSugs(n); setSugOpen(true); setSugStale(true); } }
    else if(prevQRef.current&&key.startsWith(prevQRef.current)){
      setSugs(prev=>{ const n=narrow(prev); return n.length?n:prev; }); setSugStale(true);
    }
    const seq=++sugSeqRef.current;
    const t=setTimeout(async()=>{
      abortRef.current?.abort();
      const ac=new AbortController(); abortRef.current=ac;
      try{
        const r=await fetch('/api/suggest?q='+encodeURIComponent(q),{signal:ac.signal});
        if(!r.ok||seq!==sugSeqRef.current) return; // stale letter, ignore
        const d=await r.json();
        if(seq!==sugSeqRef.current) return;
        if(Array.isArray(d.suggestions)){
          sugCacheRef.current.set(key,d.suggestions);
          if(sugCacheRef.current.size>100) sugCacheRef.current.clear();
          prevQRef.current=key;
          setSugStale(false); if(d.suggestions.length){ setSugs(d.suggestions); setSugOpen(true); setSugHi(-1); }
          else { setSugs([]); setSugOpen(false); }
        }
      }catch{}
    },prevQRef.current?40:0);
    return ()=>clearTimeout(t);
  },[query]);
  const clearStale=()=>{ if(busy) return; setSteps([]); setInfo(''); setProg(null); setVideo(''); };
  const pickSug=s=>{ clearStale(); typedRef.current=false; setQuery(s.fill); setSugs([]); setSugOpen(false); setSugHi(-1); };
  const sugKey=e=>{
    if(e.key==='Escape'){ setSugOpen(false); setSugHi(-1); return; }
    if(!sugOpen||!sugs.length) return;
    if(e.key==='ArrowDown'){ e.preventDefault(); setSugHi(h=>Math.min(sugs.length-1,h+1)); }
    else if(e.key==='ArrowUp'){ e.preventDefault(); setSugHi(h=>Math.max(-1,h-1)); }
    else if(e.key==='Enter'&&sugHi>=0){ e.preventDefault(); pickSug(sugs[sugHi]); }
    else if(e.key==='Escape'){ setSugOpen(false); }
  };
  const step=(id,label,state='active')=>setSteps(l=>{const i=l.findIndex(x=>x.id===id);const n={id,label,state};return i<0?[...l,n]:l.map((x,j)=>j===i?n:x);});
  async function go(){
    typedRef.current=false; setSugOpen(false); setSugs([]); setSugHi(-1); // Generate closes suggestions
    if(!query.trim()){ setSteps([{id:'lyrics',label:'Search a song first — type a title above',state:'error'}]); setInfo(''); setProg(null); document.getElementById('song')?.focus(); return; }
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
      // Speed (foxy 2026-12-29 "rendering got slow"): the old 39-75s
      // single-chunk path rendered a 50s clip serially in ONE function
      // (~103s live) vs ~35s for parallel 15s chunks. Always render
      // parallel chunks; crf22 keeps the total under the stitch upload
      // limit, and the single render below remains only as a rare
      // oversize fallback.
      // ALWAYS parallel chunks (foxy 2026-12-29 Headlights clip 54s
      // "1 chunk vid taking minutes"): clips estimated >4.35MB used to
      // fall back to ONE serial chunk because server stitch had a 4.5MB
      // upload limit. Browser finalize (defragmentBlob below) removed
      // that limit, so the single-chunk path is gone — every clip/full
      // renders 6s chunks spread across both hosts.
      const renderChunks=plan.chunks;
      step('render','Rendering'); setProg({done:0,total:renderChunks.length});
      let done=0, active=0;
      // True parallel (foxy 2026-12-29 "2 chunks 1.5min"): chunks were
      // Promise.all but all on ONE project sharing CPU. Spread round-robin
      // across both projects, retry on other host. Unknown host same-origin.
      // Single Render backend behind the Cloudflare Pages /api proxy
      // (2026-12-30): Vercel main+ddcd are paused, no second host to spread to.
      const HOSTS=[''];
      const renderPart=async(c,fragmented=renderChunks.length>1)=>{
        active++; setProg({done,total:renderChunks.length,active,width:CONCURRENCY});
        let last;
        for(let attempt=0;attempt<3;attempt++){ // one throttled chunk fetch must not kill the song
          const host=HOSTS[((c.index||0)+attempt)%HOSTS.length];
          try{
            let r;
            if(file){
              const fd=new FormData();
              fd.set('plan',JSON.stringify({...plan,...c,footer:footer.trim()||'FOXY TECH',fragmented}));
              fd.set('audio',file);
              r=await fetch(host+'/api/chunk',{method:'POST',body:fd});
            } else {
              r=await fetch(host+'/api/chunk',{method:'POST',headers:{'content-type':'application/json'},
                body:JSON.stringify({...plan,...c,footer:footer.trim()||'FOXY TECH',audioUrl:plan.audioUrl||audioUrl,fragmented})});
            }
            if(!r.ok){ const e=await r.json().catch(()=>({})); throw new Error(e.error||'chunk failed'); }
            const b=await r.blob(); if(b.size<10000) throw new Error('chunk too small');
            active--; setProg({done:++done,total:renderChunks.length,active,width:CONCURRENCY}); return b;
          }catch(e){ last=e; if(attempt<2) await new Promise(r=>setTimeout(r,800*(attempt+1))); }
        }
        active--; setProg({done,total:renderChunks.length,active,width:CONCURRENCY}); throw last;
      };
      try{ const h=await (await fetch('/api/health',{cache:'no-store'})).json(); CONCURRENCY=Math.max(1,Math.min(3,+h.renderConcurrency||1)); }catch{ CONCURRENCY=1; }
      setProg({done:0,total:renderChunks.length,active:0,width:CONCURRENCY});
      const parts=await pool(renderChunks,c=>renderPart(c));
      let final=parts[0];
      if(parts.length>1){
        step('render','Rendering','done'); step('stitch','Finalizing MP4');
        const total=parts.reduce((a,p)=>a+p.size,0);
        // Fast finalize (foxy 2026-12-29 "Finalizing MP4 taking long"):
        // rebuild regular faststart MP4 in the browser from the chunks
        // already downloaded — no 2.4MB upload + 2.4MB re-download to
        // /api/stitch. Any surprise falls back to the paths below.
        let defragged=null;
        try{ defragged=defragmentBlob(await Promise.all(parts.map(p=>p.arrayBuffer())));
          if(defragged.size<10000) defragged=null; }catch{ defragged=null; }
        if(defragged){ final=defragged; }
        else if(total<=4400000){ // Vercel 4.5MB request-body limit; server remuxes to faststart
          const fd=new FormData();
          parts.forEach((p,i)=>fd.append('chunks',p,`chunk${i}.mp4`));
          fd.set('offsets',JSON.stringify(renderChunks.map(c=>c.start-plan.from)));
          fd.set('title',plan.title); fd.set('artist',plan.artist); fd.set('mode',mode);
          const r=await fetch('/api/stitch',{method:'POST',body:fd});
          if(!r.ok){ const e=await r.json().catch(()=>({})); throw new Error(e.error||'finalize failed'); }
          final=await r.blob();
        } else {
          // Defrag failed AND too big for server stitch: browser stitch
          // keeps the download working (fragmented). Never re-render as
          // one serial chunk — that took minutes (Headlights 2026-12-29).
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
    <div className="bgfx" aria-hidden="true"><i className="orb o1"/><i className="orb o2"/><i className="gridfx"/></div>
    <nav className="top">
      <span className="brand"><img src="/favicon.jpg?v=mascot2" alt=""/><span><b>FOXY</b> TECH</span></span>
      <span className="navtag"><i/> videeo · lyrics.js</span>
    </nav>
    <div className="hero">
      <div className="eyebrow"><span className="dot"/> WORD-BY-WORD · IN SYNC</div>
      <h1>Lyrics, typed<br/>as <span className="grad">JavaScript</span><span className="semi">;</span><span className="hcaret" aria-hidden="true"/></h1>
      <p className="sub">Your favourite line, typed exactly when it&rsquo;s sung. Make a <b>clip of the part everyone replays</b> or the <b>full song</b> — rendered in parallel, story-ready MP4.</p>
      <div className="pills">
        <span><svg className="pic o" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M13 2 4.5 13.5H11L9.5 22 19 10h-6.5L13 2z"/></svg>Parallel rendering</span>
        <span><svg className="pic c" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 2.6-6.3"/><path d="M3 4v5h5"/></svg>Most-replayed clips</span>
        <span><svg className="pic o" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9.5 5 2.5-5 2.5z" fill="currentColor" stroke="none"/></svg>Story-ready MP4</span>
      </div>
    </div>
    <div className="grid">
      <section className="card formcard" aria-label="Create a videeo">
        <div className="field">
          <label htmlFor="song"><span className="num">01</span> Search a song</label>
          <div className="sugwrap" ref={sugWrapRef}>
            <span className="sicon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg></span>
            <input id="song" className="searchbar" type="search" inputMode="search" role="combobox" aria-expanded={sugOpen} aria-controls="suglist" value={query} autoComplete="off" placeholder="Search a song… e.g. Snowman by Sia"
              onChange={e=>{typedRef.current=true; clearStale(); setQuery(e.target.value);}}
              onKeyDown={sugKey}
              onFocus={()=>{ prewarmSug(); searchFocusedRef.current=true; if(sugs.length) setSugOpen(true);
                requestAnimationFrame(positionSearch);
                setTimeout(positionSearch,350); /* after keyboard animation */ }}
              onBlur={()=>{ searchFocusedRef.current=false;
                setTimeout(()=>{ setSugOpen(false); sugWrapRef.current?.style.removeProperty('--sug-max'); },150); }}/>
            {query&&<button type="button" className="sugx" aria-label="Clear search"
              onMouseDown={e=>{e.preventDefault(); typedRef.current=false; setQuery(''); setSugs([]); setSugOpen(false); document.getElementById('song')?.focus();}}>✕</button>}
            {sugOpen&&sugs.length>0&&<ul className={"suglist"+(sugStale?" stale":"")} id="suglist" role="listbox">
              {sugs.map((s,i)=><li key={s.fill+i} role="option" aria-selected={i===sugHi}
                className={'sugitem'+(i===sugHi?' hi':'')}
                onMouseDown={e=>{e.preventDefault(); pickSug(s);}}
                onMouseEnter={()=>setSugHi(i)}>
                {s.thumb&&<img src={s.thumb} alt="" width="40" height="40" loading="lazy" decoding="async" fetchPriority="low"/>}
                <span className="sugtxt"><b>{s.title}</b><small>{s.artist}{s.duration?' · '+s.duration:''}</small></span>
              </li>)}
            </ul>}
          </div>
        </div>
        <div className="field">
          <label htmlFor="audiolink"><span className="num">02</span> Audio <em>optional — we fetch it for you</em></label>
          <input id="audiolink" value={audioUrl} onChange={e=>setAudioUrl(e.target.value)} placeholder="Paste audio link"/>
          <div className="or"><span>or upload your own</span></div>
          <label className={'drop'+(drag?' over':'')+(file?' has':'')}
            onDragOver={e=>{e.preventDefault(); setDrag(true);}}
            onDragLeave={()=>setDrag(false)}
            onDrop={e=>{e.preventDefault(); setDrag(false); const f=e.dataTransfer.files?.[0]; if(f) setFile(f);}}>
            <input type="file" accept="audio/*" onChange={e=>setFile(e.target.files?.[0]||null)}/>
            <span className="dropicon" aria-hidden="true">{file?'🎧':'⬆'}</span>
            <span className="droptxt"><b>{file?file.name:'Drop audio here, or tap to choose'}</b><small>{file?'Tap to replace · we use this exact audio':'MP3, M4A, WAV — stays your version, your timing'}</small></span>
            {file&&<button type="button" className="dropx" aria-label="Remove uploaded audio"
              onClick={e=>{e.preventDefault(); setFile(null);}}>✕</button>}
          </label>
        </div>
        <div className="field">
          <label><span className="num">03</span> Mode</label>
          <div className="row">
            <div className={'seg'+(mode==='full'?' full':'')} role="group" aria-label="Mode">
              <button type="button" aria-pressed={mode==='clip'} className={mode==='clip'?'on':''} onClick={()=>setMode('clip')}>🔥 Clip<small>most-replayed part</small></button>
              <button type="button" aria-pressed={mode==='full'} className={mode==='full'?'on':''} onClick={()=>setMode('full')}>🎵 Full song<small>start to finish</small></button>
            </div>
            {mode==='clip'&&<div className="startbox"><label htmlFor="clipstart">Clip start (sec)</label>
              <input id="clipstart" value={start} onChange={e=>setStart(e.target.value)} placeholder="auto" inputMode="numeric"/></div>}
          </div>
        </div>
        <div className="field">
          <label htmlFor="footer"><span className="num">04</span> Video footer <em>optional — your name/brand</em></label>
          <input id="footer" value={footer} onChange={e=>setFooter(e.target.value)} placeholder="FOXY TECH" maxLength={24}/>
        </div>
        <button className="go" disabled={busy} onClick={go}><span>{busy?'Rendering your videeo…':'Generate video'}</span><span className="goarrow" aria-hidden="true">{busy?'◌':'→'}</span></button>
        {steps.length>0&&<div className="steps" aria-live="polite">{info&&<div className="sinfo">{info}</div>}{steps.map(x=><div key={x.id} className={'srow '+x.state}><span className="sdot">{x.state==='done'?'✓':x.state==='error'?'✕':''}</span><span>{x.label}{x.id==='render'&&prog?` ${prog.done}/${prog.total}${prog.width>1?` · ${prog.width} parallel${prog.active?` (${prog.active} active)`:''}`:''}`:''}</span></div>)}{prog&&<div className="sbar"><i style={{width:(prog.total?prog.done/prog.total*100:0)+'%'}}/></div>}</div>}
        {video&&<div className="result"><video src={video} controls playsInline controlsList="nodownload"/>
          <a href={video} download={fileName}><button className="dl">⬇ Download MP4</button></a></div>}
      </section>
      <aside className="preview" aria-hidden="true">
        <div className="phone">
          <div className="notch"/>
          <div className="screen">
            <div className="bar"><i/><i/><i/><span className="tab on">lyrics.ts</span><span className="tab">beat.json</span></div>
            <div className="crumb">videeo › <b>lyrics.ts</b> <span className="choruspill">CHORUS</span></div>
            <div className="code">
              <div><span className="ln">1</span><span className="kw">const</span> lyrics = <span className="fn">sync</span>(song);</div>
              <div><span className="ln">2</span><span className="dim">// typed word-by-word,</span></div>
              <div><span className="ln">3</span><span className="dim">// exactly when it&rsquo;s sung</span></div>
              <div className="active"><span className="ln">4</span>i.<span className="fn">love</span>(you, <span className="str">"forever"</span>);<span className="caret"/></div>
              <div><span className="ln">5</span><span className="kw">return</span> my.snowman + me;</div>
              <div><span className="ln">6</span><span className="ghost">please.dontCry(no.tears(now))</span></div>
            </div>
            <div className="eq"><i/><i/><i/><i/><i/><i/><i/><i/><i/><i/><i/><i/></div>
            <div className="pbar"><i/></div>
            <div className="pfoot">FOXY TECH</div>
          </div>
        </div>
        <div className="float f1">♪ word-by-word sync</div>
        <div className="float f2">🔥 most-replayed clip</div>
      </aside>
    </div>
    <details className="card api">
      <summary><span>{'</>'} API for developers</span><span className="chev">⌄</span></summary>
      <pre>{`POST /api/generate
{ "query": "Shape of You by Ed Sheeran",
  "audioUrl": "optional — fetched by query if omitted",
  "mode": "clip" | "full" }
→ video/mp4

Parallel flow (full songs):
POST /api/prepare  → plan + chunks[]
POST /api/chunk    → one 6s fMP4 chunk (call all in parallel, fragmented:true)
POST /api/stitch     → chunks + offsets, returns regular faststart MP4\n(browser stitch is only a fallback for long full songs)`}</pre>
    </details>
    <footer><img src="/favicon.jpg?v=mascot2" alt=""/> FOXY TECH · videeo — lyrics, typed as JavaScript · <a href="/privacy" style={{color:'inherit'}}>Privacy</a> · <a href="/terms" style={{color:'inherit'}}>Terms</a> · <a href="/contact" style={{color:'inherit'}}>Contact</a></footer>
  </main>;
}
