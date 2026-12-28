
import { downloadAudio, renderChunk, mp4, jsonErr } from '@/lib/server.js';
import { fetchAudioBuffer } from '@/lib/audioByQuery.js';
export const runtime='nodejs'; export const maxDuration=300;
export async function POST(req){
  try{
    let b,audioBuffer;
    if((req.headers.get('content-type')||'').includes('multipart')){
      const fd=await req.formData(); b=JSON.parse(fd.get('plan'));
      const f=fd.get('audio'); if(!f) throw new Error('audio file required');
      audioBuffer=Buffer.from(await f.arrayBuffer());
    } else { b=await req.json(); audioBuffer=/apix\.wolvarex\.com|xcasper\.space/.test(b.audioUrl||'')?await fetchAudioBuffer(b.audioUrl):await downloadAudio(b.audioUrl); }
    const {title,artist,lines,start,seconds}=b;
    if(!lines?.length||seconds==null) throw new Error('plan with lines/start/seconds required (call /api/prepare first)');
    const buf=await renderChunk({audioBuffer,title,artist,lines,start:+start,seconds:+seconds,fragmented:!!b.fragmented,from:b.from,totalSeconds:b.totalSeconds||0,audioStart:b.audioStart==null?null:+b.audioStart,pace:b.pace?+b.pace:null,footer:b.footer||null});
    return mp4(buf,`chunk-${b.index??0}.mp4`);
  }catch(e){ return jsonErr(e,500); }
}
