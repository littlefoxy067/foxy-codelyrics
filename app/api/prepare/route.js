
import { downloadAudio, prepare, jsonErr } from '@/lib/server.js';
export const runtime='nodejs'; export const maxDuration=300;
export async function POST(req){
  try{
    let query,mode,start,audioBuffer,audioUrl=null;
    if((req.headers.get('content-type')||'').includes('multipart')){
      const fd=await req.formData(); query=fd.get('query'); mode=fd.get('mode')||'clip'; start=fd.get('start');
      const f=fd.get('audio'); if(!f) throw new Error('upload an audio file or give audioUrl');
      audioBuffer=Buffer.from(await f.arrayBuffer());
    } else {
      const b=await req.json(); ({query,mode='clip',start=null,audioUrl}=b);
      if(!audioUrl) throw new Error('give audioUrl (direct mp3/m4a link) or upload audio');
      audioBuffer=await downloadAudio(audioUrl);
    }
    if(!query) throw new Error('query is required, e.g. "Shape of You by Ed Sheeran"');
    const plan=await prepare({query,audioBuffer,mode,start:start==null||start===''?null:+start});
    return Response.json({...plan,audioUrl});
  }catch(e){ return jsonErr(e); }
}
