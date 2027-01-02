import { downloadAudio, renderChunk, mp4, jsonErr } from '@/lib/server.js';
import { fetchAudioBuffer } from '@/lib/audioByQuery.js';
import { backendAuthError } from '@/lib/backendAuth.js';
export const runtime='nodejs'; export const maxDuration=300;
// No CORS: the site calls same-origin through the Pages proxy and the
// bot calls server-side. Cross-origin browser use is not supported.
export async function POST(req){
  const denied=backendAuthError(req); if(denied) return denied;
  try{
    if(+(req.headers.get('content-length')||0)>70*1024*1024) throw new Error('upload too large (60MB max)');
    let b,audioBuffer;
    if((req.headers.get('content-type')||'').includes('multipart')){
      const fd=await req.formData(); b=JSON.parse(fd.get('plan'));
      const f=fd.get('audio'); if(!f) throw new Error('audio file required');
      if(f.size>60*1024*1024) throw new Error('upload too large (60MB max)');
      audioBuffer=Buffer.from(await f.arrayBuffer());
    } else { b=await req.json(); audioBuffer=/^https:\/\/(apix\.wolvarex\.com|ytv\.xcasper\.space)\//.test(b.audioUrl||'')?await fetchAudioBuffer(b.audioUrl):await downloadAudio(b.audioUrl); }
    const {title,artist,lines,start,seconds}=b;
    if(!Array.isArray(lines)||!lines.length||lines.length>5000||seconds==null) throw new Error('plan with lines/start/seconds required (call /api/prepare first)');
    if(!(+seconds>0&&+seconds<=60)||!(+start>=0&&+start<=7200)) throw new Error('chunk start/seconds out of range');
    const buf=await renderChunk({audioBuffer,title:String(title||'').slice(0,200),artist:String(artist||'').slice(0,200),lines,start:+start,seconds:+seconds,fragmented:!!b.fragmented,from:b.from,totalSeconds:b.totalSeconds||0,audioStart:b.audioStart==null?null:+b.audioStart,pace:b.pace?+b.pace:null,footer:b.footer?String(b.footer).slice(0,24):null});
    return mp4(buf,`chunk-${b.index??0}.mp4`);
  }catch(e){ return jsonErr(e,500); }
}
