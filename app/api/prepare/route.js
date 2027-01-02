import { downloadAudio, prepare, jsonErr } from '@/lib/server.js';
import { fetchAudioByQuery, fetchAudioBuffer } from '@/lib/audioByQuery.js';
import { backendAuthError } from '@/lib/backendAuth.js';
export const runtime='nodejs'; export const maxDuration=300;
// Provider hosts whose audio is cached/deduped; hostname-exact, both
// paths run the SSRF guard either way.
const viaCache=u=>{ try{ return ['apix.wolvarex.com','ytv.xcasper.space'].includes(new URL(u).hostname); }catch{ return false; } };
export async function POST(req){
  const denied=backendAuthError(req); if(denied) return denied;
  try{
    if(+(req.headers.get('content-length')||0)>70*1024*1024) throw new Error('upload too large (60MB max)');
    let query,mode,start,audioBuffer,audioUrl=null,audioTitle='',videoId=null;
    if((req.headers.get('content-type')||'').includes('multipart')){
      const fd=await req.formData(); query=fd.get('query'); mode=fd.get('mode')||'clip'; start=fd.get('start');
      const f=fd.get('audio'); if(!f) throw new Error('upload an audio file or give audioUrl');
      if(f.size>60*1024*1024) throw new Error('upload too large (60MB max)');
      audioBuffer=Buffer.from(await f.arrayBuffer());
    } else {
      const b=await req.json(); ({query,mode='clip',start=null,audioUrl,audioTitle=''}=b);
      if(!query) throw new Error('query is required, e.g. "Shape of You by Ed Sheeran"');
      if(audioUrl) audioBuffer=viaCache(audioUrl)?await fetchAudioBuffer(audioUrl):await downloadAudio(audioUrl);
      else { const r=await fetchAudioByQuery(query); audioBuffer=r.buffer; audioUrl=r.audioUrl; audioTitle=r.title||''; videoId=r.videoId||null; }
    }
    if(!query||String(query).length>200) throw new Error('query is required, e.g. "Shape of You by Ed Sheeran"');
    if(!['clip','full','chorus'].includes(mode)) mode='clip';
    const plan=await prepare({query,audioBuffer,mode,start:start==null||start===''?null:+start,audioTitle,videoId});
    return Response.json({...plan,audioUrl},{headers:{'Cache-Control':'no-store'}});
  }catch(e){ return jsonErr(e); }
}
