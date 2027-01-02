// One-shot API: POST {query, audioUrl?, mode:"clip"|"full", start?} — audioUrl optional, fetched by query server-side.
// clip = single render. full = chunks rendered in PARALLEL inside this
// request, then stitched. For very long songs prefer prepare/chunk/stitch
// so each chunk is its own function invocation.
import { downloadAudio, prepare, renderChunk, stitch, mp4, jsonErr } from '@/lib/server.js';
import { fetchAudioByQuery, fetchAudioBuffer } from '@/lib/audioByQuery.js';
import { videeoFilename } from '@/lib/videeoFilename.js';
import { backendAuthError } from '@/lib/backendAuth.js';
export const runtime='nodejs'; export const maxDuration=300;
export async function POST(req){
  const denied=backendAuthError(req); if(denied) return denied;
  try{
    if(+(req.headers.get('content-length')||0)>64*1024) throw new Error('request too large');
    let {query,audioUrl,mode='clip',start=null,audioTitle='',videoId=null}=await req.json();
    if(!query||String(query).length>200) throw new Error('query is required (audioUrl optional)');
    if(!['clip','full','chorus'].includes(mode)) mode='clip';
    let audioBuffer;
    if(!audioUrl){ const r=await fetchAudioByQuery(query); audioBuffer=r.buffer; audioUrl=r.audioUrl; audioTitle=r.title||''; videoId=r.videoId||null; }
    else audioBuffer=/^https:\/\/(apix\.wolvarex\.com|ytv\.xcasper\.space)\//.test(audioUrl)?await fetchAudioBuffer(audioUrl):await downloadAudio(audioUrl);
    const plan=await prepare({query,audioBuffer,mode,start,audioTitle,videoId});
    const frag=plan.chunks.length>1;
    const parts=await Promise.all(plan.chunks.map(c=>renderChunk({audioBuffer,...plan,start:c.start,seconds:c.seconds,fragmented:frag})));
    const buf=parts.length===1?parts[0]:await stitch(parts,plan.chunks.map(c=>c.start-plan.from));
    return mp4(buf,videeoFilename(plan.title,plan.artist,mode));
  }catch(e){ return jsonErr(e,500); }
}
export async function GET(req){
  const u=new URL(req.url);
  const headers={'content-type':'application/json'};
  const secret=req.headers.get('x-videeo-secret');
  if(secret) headers['x-videeo-secret']=secret;
  return POST(new Request(req.url,{method:'POST',headers,
    body:JSON.stringify({query:u.searchParams.get('query'),audioUrl:u.searchParams.get('audioUrl'),mode:u.searchParams.get('mode')||'clip',start:u.searchParams.get('start')})}));
}
