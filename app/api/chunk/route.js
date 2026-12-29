
import { downloadAudio, renderChunk, mp4, jsonErr } from '@/lib/server.js';
import { fetchAudioBuffer } from '@/lib/audioByQuery.js';
export const runtime='nodejs'; export const maxDuration=300;
// CORS: web client spreads chunks across main+ddcd projects (separate CPU
// pools) so browser calls this route cross-origin from the sister host.
const CORS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'POST,OPTIONS','Access-Control-Allow-Headers':'content-type'};
export async function OPTIONS(){ return new Response(null,{status:204,headers:CORS}); }
const corsify=res=>{ for(const [k,v] of Object.entries(CORS)) res.headers.set(k,v); return res; };
export async function POST(req){
  try{
    let b,audioBuffer;
    if((req.headers.get('content-type')||'').includes('multipart')){
      const fd=await req.formData(); b=JSON.parse(fd.get('plan'));
      const f=fd.get('audio'); if(!f) throw new Error('audio file required');
      audioBuffer=Buffer.from(await f.arrayBuffer());
    } else { b=await req.json(); audioBuffer=(b.audioUrl||'').includes('apix.wolvarex.com')?await fetchAudioBuffer(b.audioUrl):await downloadAudio(b.audioUrl); }
    const {title,artist,lines,start,seconds}=b;
    if(!lines?.length||seconds==null) throw new Error('plan with lines/start/seconds required (call /api/prepare first)');
    const buf=await renderChunk({audioBuffer,title,artist,lines,start:+start,seconds:+seconds,fragmented:!!b.fragmented,from:b.from,totalSeconds:b.totalSeconds||0,audioStart:b.audioStart==null?null:+b.audioStart,pace:b.pace?+b.pace:null,footer:b.footer||null});
    return corsify(mp4(buf,`chunk-${b.index??0}.mp4`));
  }catch(e){ return corsify(jsonErr(e,500)); }
}
