
import { stitch, mp4, jsonErr } from '@/lib/server.js';
export const runtime='nodejs'; export const maxDuration=300;
export async function POST(req){
  try{
    const fd=await req.formData();
    const files=fd.getAll('chunks');
    if(!files.length) throw new Error('send chunk mp4 files as "chunks" in order');
    const buffers=[];
    for(const f of files) buffers.push(Buffer.from(await f.arrayBuffer()));
    const offsets=JSON.parse(fd.get('offsets')||'null');
    if(!offsets) throw new Error('send offsets JSON array (chunk start seconds) — browser UI stitches locally, no upload');
    return mp4(await stitch(buffers,offsets),'foxy-codelyrics-full.mp4');
  }catch(e){ return jsonErr(e,500); }
}
