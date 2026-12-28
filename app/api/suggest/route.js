// Song autocomplete: yt-search (already a dependency, no key to expose).
// Brief in-instance cache + client debounce keep it rate-limit friendly.
// Fails silently with an empty list; typing/generate never depend on it.
export const runtime='nodejs'; export const maxDuration=30;
const cache=new Map();
const BAD=/live|cover|remix|karaoke|sped|slowed|instrumental|reaction|tutorial/i;
function cleanTitle(t){
  return String(t||'')
    .replace(/\s*[\[(](official[^\])]*|lyrics?[^\])]*|audio|video|hd|4k)[\])]/gi,'')
    .replace(/\s+/g,' ').trim();
}
function cleanArtist(a){
  return String(a||'').replace(/\s*-\s*topic$/i,'').replace(/vevo$/i,'').trim();
}
export async function GET(req){
  const q=(new URL(req.url).searchParams.get('q')||'').trim();
  if(q.length<2||q.length>80) return Response.json({suggestions:[]});
  const key=q.toLowerCase();
  const hit=cache.get(key);
  if(hit&&Date.now()-hit.at<5*60*1000) return Response.json({suggestions:hit.list});
  try{
    const { default:yts }=await import('yt-search');
    const { videos }=await yts(/\b(song|official|by)\b/i.test(q)?q:q+' song');
    const seen=new Set(); const list=[];
    for(const v of videos||[]){
      if(BAD.test(v.title||'')) continue;
      const secs=v.duration?.seconds||0;
      if(secs&&(secs<60||secs>1200)) continue; // no shorts, no compilations
      const artist=cleanArtist(v.author?.name);
      let title=cleanTitle(v.title);
      // "Artist - Title" uploads: split so display/fill stay tidy.
      if(artist&&title.toLowerCase().startsWith(artist.toLowerCase()+' - '))
        title=title.slice(artist.length+3).trim();
      if(!title) continue;
      const fill=title.includes(' - ')?title:(artist?`${title} by ${artist}`:title);
      const dedupe=fill.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
      if(seen.has(dedupe)) continue;
      seen.add(dedupe);
      list.push({title,artist,fill,
        duration:v.duration?.timestamp||'',
        thumb:v.thumbnail||v.image||''});
      if(list.length>=7) break;
    }
    if(cache.size>200) cache.clear();
    cache.set(key,{at:Date.now(),list});
    return Response.json({suggestions:list});
  }catch{
    return Response.json({suggestions:[]});
  }
}
