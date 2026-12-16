
import { fetchSyncedLyrics, probeDuration, renderCodeLyrics, CLIP_SECONDS } from './codeLyrics.js';
import fs from 'fs'; import os from 'os'; import path from 'path';
import { spawn } from 'child_process';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
export const CHUNK_SECONDS = 30;
export function ffmpegBin(){ try{ const p=require('ffmpeg-static'); if(p&&fs.existsSync(p)) return p; }catch{} return 'ffmpeg'; }
export async function downloadAudio(url){
  if(!/^https?:\/\//i.test(url||'')) throw new Error('audioUrl must be a direct http(s) audio link');
  const r = await fetch(url,{signal:AbortSignal.timeout(60000),headers:{'User-Agent':'FOXY CodeLyrics'}});
  if(!r.ok) throw new Error('audio download failed HTTP '+r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  if(buf.length<10000) throw new Error('audio file too small');
  if(buf.length>60*1024*1024) throw new Error('audio file too large (60MB max)');
  return buf;
}
export async function prepare({query,audioBuffer,mode='clip',start=null}){
  const duration = await probeDuration(audioBuffer);
  if(!duration) throw new Error('could not read audio duration');
  const song = await fetchSyncedLyrics(query,duration,'');
  if(!song?.lines?.length) throw new Error('no synced lyrics found — try "Song by Artist"');
  let from=0, seconds=duration;
  if(mode!=='full'){
    if(start!=null) from=Math.max(0,+start);
    else { const i=Math.min(song.lines.length-1,Math.floor(song.lines.length*0.35)); from=Math.max(0,song.lines[i].time-0.4); }
    from=Math.min(from,Math.max(0,duration-CLIP_SECONDS)); seconds=Math.min(CLIP_SECONDS,duration-from);
  }
  const chunks=[];
  for(let s=from;s<from+seconds-0.05;s+=CHUNK_SECONDS)
    chunks.push({index:chunks.length,start:+s.toFixed(2),seconds:+Math.min(CHUNK_SECONDS,from+seconds-s).toFixed(2)});
  return {title:song.title,artist:song.artist,duration:+duration.toFixed(2),lrcDuration:song.duration,offset:song.offset,mode,from:+from.toFixed(2),seconds:+seconds.toFixed(2),lines:song.lines,chunks};
}
export function windowLines(lines,start,seconds){
  // keep a few lines before/after so scroll + ghost code look right at chunk edges
  return lines.filter((l,i)=>{
    const next=lines[i+1]?.time ?? l.time+4;
    return next>start-12 && l.time<start+seconds+12;
  });
}
export async function renderChunk({audioBuffer,title,artist,lines,start,seconds}){
  return renderCodeLyrics({audioBuffer,title,artist,lines:windowLines(lines,start,seconds),start,seconds});
}
export async function stitch(buffers){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'foxy-stitch-'));
  try{
    const list=buffers.map((b,i)=>{const f=path.join(dir,`c${i}.mp4`);fs.writeFileSync(f,b);return `file '${f}'`;}).join('\n');
    fs.writeFileSync(path.join(dir,'list.txt'),list);
    const out=path.join(dir,'out.mp4');
    await new Promise((resolve,reject)=>{
      const ff=spawn(ffmpegBin(),['-y','-f','concat','-safe','0','-i',path.join(dir,'list.txt'),'-c','copy','-movflags','+faststart',out],{stdio:['ignore','ignore','pipe']});
      let e=''; ff.stderr.on('data',d=>e=(e+d).slice(-1500));
      ff.on('error',reject); ff.on('close',c=>c===0?resolve():reject(new Error('stitch failed: '+e.slice(-300))));
    });
    return fs.readFileSync(out);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}
export const jsonErr=(e,status=400)=>Response.json({error:String(e?.message||e)},{status});
export const mp4=(buf,name='foxy-codelyrics.mp4')=>new Response(buf,{headers:{'Content-Type':'video/mp4','Content-Disposition':`attachment; filename="${name}"`,'Cache-Control':'no-store'}});
