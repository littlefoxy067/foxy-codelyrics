
import { downloadAudio, prepare, jsonErr } from '@/lib/server.js';
import { fetchAudioByQuery, fetchAudioBuffer } from '@/lib/audioByQuery.js';
export const runtime='nodejs'; export const maxDuration=300;
const viaCache=u=>/apix\.wolvarex\.com|xcasper\.space/.test(u||'');
export async function POST(req){
  try{
    let query,mode,start,audioBuffer,audioUrl=null,audioTitle='',videoId=null;
    if((req.headers.get('content-type')||'').includes('multipart')){
      const fd=await req.formData(); query=fd.get('query'); mode=fd.get('mode')||'clip'; start=fd.get('start');
      const f=fd.get('audio'); if(!f) throw new Error('upload an audio file or give audioUrl');
      audioBuffer=Buffer.from(await f.arrayBuffer());
    } else {
      const b=await req.json(); ({query,mode='clip',start=null,audioUrl,audioTitle=''}=b);
      if(!query) throw new Error('query is required, e.g. "Shape of You by Ed Sheeran"');
      if(audioUrl) audioBuffer=viaCache(audioUrl)?await fetchAudioBuffer(audioUrl):await downloadAudio(audioUrl);
      else { const r=await fetchAudioByQuery(query); audioBuffer=r.buffer; audioUrl=r.audioUrl; audioTitle=r.title||''; videoId=r.videoId||null; }
    }
    if(!query) throw new Error('query is required, e.g. "Shape of You by Ed Sheeran"');
    const plan=await prepare({query,audioBuffer,mode,start:start==null||start===''?null:+start,audioTitle,videoId});
    return Response.json({...plan,audioUrl});
  }catch(e){ return jsonErr(e); }
}
