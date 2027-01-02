import { stitch, mp4, jsonErr } from '@/lib/server.js';
import { videeoFilename } from '@/lib/videeoFilename.js';
import { backendAuthError } from '@/lib/backendAuth.js';
export const runtime='nodejs'; export const maxDuration=300;
export async function POST(req){
  const denied=backendAuthError(req); if(denied) return denied;
  try{
    if(+(req.headers.get('content-length')||0)>160*1024*1024) throw new Error('upload too large');
    const fd=await req.formData();
    const files=fd.getAll('chunks');
    if(!files.length||files.length>200) throw new Error('send chunk mp4 files as "chunks" in order (max 200)');
    let total=0; const buffers=[];
    for(const f of files){ total+=f.size||0; if(total>150*1024*1024) throw new Error('upload too large'); buffers.push(Buffer.from(await f.arrayBuffer())); }
    const offsets=JSON.parse(fd.get('offsets')||'null');
    if(!Array.isArray(offsets)||offsets.length!==files.length) throw new Error('send offsets JSON array (chunk start seconds) — browser UI stitches locally, no upload');
    return mp4(await stitch(buffers,offsets),videeoFilename(fd.get('title'),fd.get('artist'),fd.get('mode')||'full'));
  }catch(e){ return jsonErr(e,500); }
}
