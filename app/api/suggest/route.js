// Song autocomplete, letter-by-letter fast (foxy 2026-12-29: "sugestion
// slow should be leter by leter"). yt-search took 1-1.9s per prefix, so
// suggestions now race Deezer + iTunes catalog search (both keyless,
// music-only, clean title/artist/duration/artwork) and take whichever
// answers first with results. Responses are edge-cached (s-maxage) so a
// repeated prefix is served from the CDN, plus a brief in-instance cache.
// Fails silently with an empty list; typing/generate never depend on it.
export const runtime='edge'; // no Node deps: edge cold-start is far cheaper than a Node function, first letter pops sooner
const cache=new Map();
const BAD=/\b(instrumental|karaoke|sped up|slowed|remix|acoustic|cover|tribute)\b/i;
const norm=s=>String(s||'').toLowerCase().replace(/[’‘]/g,"'").replace(/[^a-z0-9' ]+/g,' ').replace(/\s+/g,' ').trim();
const fmt=s=>{const t=Math.round(s||0);return t?`${Math.floor(t/60)}:${String(t%60).padStart(2,'0')}`:''};
function tidy(list,q){
  const seen=new Set(); const out=[];
  const ql=norm(q);
  for(const s of list){
    if(!s.title||!s.artist||BAD.test(s.title)) continue;
    const secs=s.secs||0;
    if(secs&&(secs<45||secs>1200)) continue;
    const fill=`${s.title} by ${s.artist}`;
    const dedupe=fill.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
    if(seen.has(dedupe)) continue;
    seen.add(dedupe);
    const score=(norm(s.title).startsWith(ql)?0:2)+(norm(s.artist).startsWith(ql)?0:1);
    out.push({title:s.title,artist:s.artist,fill,duration:fmt(secs),thumb:s.thumb||'',score});
  }
  out.sort((a,b)=>a.score-b.score);
  return out.slice(0,7).map(({score,...s})=>s);
}
async function fromDeezer(q,signal){
  const r=await fetch(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=12`,{signal});
  if(!r.ok) throw new Error('deezer');
  const d=await r.json();
  return tidy((d.data||[]).map(t=>({title:t.title,artist:t.artist?.name,secs:t.duration,thumb:t.album?.cover_small||t.album?.cover})),q);
}
async function fromItunes(q,signal){
  const r=await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=music&entity=song&limit=12`,{signal});
  if(!r.ok) throw new Error('itunes');
  const d=await r.json();
  return tidy((d.results||[]).map(t=>({title:t.trackName,artist:t.artistName,secs:(t.trackTimeMillis||0)/1000,thumb:(t.artworkUrl100||'')})),q);
}
export async function GET(req){
  const q=(new URL(req.url).searchParams.get('q')||'').trim().replace(/\s+/g,' ');
  const headers={'cache-control':'public, max-age=300, s-maxage=86400, stale-while-revalidate=604800'};
  if(q.length<1||q.length>80) return Response.json({suggestions:[]},{headers});
  const key=q.toLowerCase();
  const hit=cache.get(key);
  if(hit&&Date.now()-hit.at<10*60*1000) return Response.json({suggestions:hit.list},{headers});
  const ac=new AbortController();
  const timer=setTimeout(()=>ac.abort(),4000);
  try{
    // First source back with actual results wins; loser is aborted.
    const list=await new Promise((resolve,reject)=>{
      let pending=2, done=false;
      const fail=()=>{ if(--pending===0&&!done){ done=true; reject(new Error('none')); } };
      for(const fn of [fromDeezer,fromItunes]){
        fn(q,ac.signal).then(l=>{
          if(done) return;
          if(l.length){ done=true; resolve(l); } else fail();
        }).catch(fail);
      }
    });
    ac.abort();
    if(cache.size>500) cache.clear();
    cache.set(key,{at:Date.now(),list});
    return Response.json({suggestions:list},{headers});
  }catch{
    return Response.json({suggestions:[]},{headers:{'cache-control':'public, s-maxage=60'}});
  }finally{ clearTimeout(timer); }
}
