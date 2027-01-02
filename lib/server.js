import { stitchFmp4 } from './stitchFmp4.js';
import { fetchPublicHttpsBuffer, validatePublicHttpsUrl } from './ssrfGuard.js';

import { BIG_RENDER, fetchSyncedLyrics, probeDuration, renderCodeLyrics, detectChorus, pickBestClip, pickChorusCard, sweepTmp, songPace, countLyricRows, CLIP_SECONDS } from './codeLyrics.js';
import fs from 'fs'; import os from 'os'; import path from 'path';
import { spawn } from 'child_process';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
export const CHUNK_SECONDS = +(process.env.VIDEEO_CHUNK_SECONDS || (BIG_RENDER ? 6 : 3)); // Solare 5GiB 6s chunks; Render 512MB/0.1CPU 3s
export const RENDER_CONCURRENCY = +(process.env.VIDEEO_CLIENT_CONCURRENCY || (BIG_RENDER ? 3 : 1)); // client pool width reported by /api/health: fire chunks in parallel so audio fetch/setup overlaps (Snowman 55.6s vs 63.7s serial, 2026-12-30)
const RENDER_QUEUE = +(process.env.VIDEEO_RENDER_CONCURRENCY || 1); // server render queue stays 1 on 1 CPU: true 2-wide render measured 59.5s, slower
export function ffmpegBin(){ try{ const p=require('ffmpeg-static'); if(p&&fs.existsSync(p)) return p; }catch{} return 'ffmpeg'; }
export async function downloadAudio(url){
  // SSRF guard: https only, public addresses only, redirects
  // re-validated, body streamed under a hard cap (lib/ssrfGuard.js).
  // Validated before the cache lookup so a blocked URL is never
  // served from cache either.
  await validatePublicHttpsUrl(url);
  const { createHash } = await import('crypto');
  const cacheFile = path.join(os.tmpdir(), 'videeo-audio-cache',
    createHash('sha256').update(String(url)).digest('hex') + '.audio');
  try {
    const st = fs.statSync(cacheFile);
    if (st.size > 10000 && Date.now() - st.mtimeMs < 30 * 60 * 1000)
      return fs.readFileSync(cacheFile);
  } catch {}
  let last;
  for(let attempt=0;attempt<3;attempt++){
    try{
      const { buffer: buf } = await fetchPublicHttpsBuffer(url,{timeoutMs:60000,headers:{'User-Agent':'FOXY CodeLyrics'}});
      if(buf.length<10000) throw new Error('audio file too small');
      try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
        fs.writeFileSync(cacheFile + '.tmp', buf); fs.renameSync(cacheFile + '.tmp', cacheFile); } catch {}
      return buf;
    }catch(e){ last=e; if(attempt<2) await new Promise(r=>setTimeout(r,600*(attempt+1))); }
  }
  throw last;
}
export async function prepare({query,audioBuffer,mode='clip',start=null,audioTitle=''}){
  sweepTmp();
  const duration = await probeDuration(audioBuffer);
  if(!duration) throw new Error('could not read audio duration');
  const song = await fetchSyncedLyrics(query,duration,audioTitle,audioBuffer);
  if(song?.plainOnly)
    throw new Error(`videeo not possible for "${song.title}${song.artist?' — '+song.artist:''}": no synced lyrics exist for this song yet (only plain text), so the words would be out of sync — try another song`);
  if(!song?.lines?.length) throw new Error('videeo not possible — no synced lyrics found, try "Song by Artist"');
  if(song.match?.confidence==='mismatch')
    throw new Error(`audio (${song.match.audioDuration}s) and synced lyrics (${song.match.lyricsDuration}s) look like different recordings — try the official audio, or upload/paste the exact song file`);
  const chorus=detectChorus(song.lines); song.lines=chorus.lines;
  let from=0, seconds=duration, clipReason=null, chorusCard=null;
  if(mode==='chorus'){
    // Chorus Card: confident chorus only — no confident repeated block
    // means not possible, never a guessed section labelled as chorus.
    chorusCard=pickChorusCard(song.lines,duration);
    if(!chorusCard)
      throw new Error(`chorus card not possible for "${song.title}${song.artist?' — '+song.artist:''}": no confident chorus (a repeated block) found in the synced lyrics — try the 30s clip instead`);
    from=chorusCard.start; seconds=chorusCard.seconds; clipReason=chorusCard.reason;
    from=Math.min(from,Math.max(0,duration-seconds)); seconds=Math.min(seconds,duration-from);
  } else if(mode!=='full'){
    if(start!=null){ from=Math.max(0,+start); seconds=CLIP_SECONDS; clipReason='chosen start'; }
    else { const pick=pickBestClip(song.lines,duration,{title:song.title});
      from=pick.start; seconds=pick.seconds; clipReason=pick.reason; }
    from=Math.min(from,Math.max(0,duration-seconds)); seconds=Math.min(seconds,duration-from);
  }
  const chunks=[];
  for(let s=from;s<from+seconds-0.05;s+=CHUNK_SECONDS)
    chunks.push({index:chunks.length,start:+s.toFixed(2),seconds:+Math.min(CHUNK_SECONDS,from+seconds-s).toFixed(2)});
  // Merge a tiny tail chunk into the previous one: a 0.07s sliver chunk
  // costs a whole function invocation + stitch boundary for nothing.
  if(chunks.length>1 && chunks[chunks.length-1].seconds<1.5){
    const tail=chunks.pop();
    chunks[chunks.length-1].seconds=+(chunks[chunks.length-1].seconds+tail.seconds).toFixed(2);
  }
  return {title:song.title,artist:song.artist,chorus:chorus.ranges,chorusCard,clipReason,match:song.match,duration:+duration.toFixed(2),lrcDuration:song.duration,offset:song.offset,mode,from:+from.toFixed(2),seconds:+seconds.toFixed(2),totalSeconds:+seconds.toFixed(2),lines:song.lines,pace:+songPace(song.lines).toFixed(2),chunks};
}
export function windowLines(lines,start,seconds){
  // keep a few lines before/after so scroll + ghost code look right at chunk edges
  return lines.filter((l,i)=>{
    const next=lines[i+1]?.time ?? l.time+4;
    return next>start-12 && l.time<start+seconds+12;
  });
}
// Render free = 512MB RAM / 0.1 CPU, one instance. Cap concurrent ffmpeg
// renders at 1 and queue the rest instead of OOM-killing the instance
// (bot + web can both fire chunks). Queue wait is unbounded by design:
// a slow render beats a dead backend. Sync/render code untouched.
let renderActive=0; const renderQueue=[];
async function renderSlot(){
  if(renderActive<RENDER_QUEUE){ renderActive++; return; }
  await new Promise(r=>renderQueue.push(r)); renderActive++;
}
function renderRelease(){ renderActive--; const next=renderQueue.shift(); if(next) next(); }
export async function renderChunk(args){
  await renderSlot();
  try{ return await renderChunkInner(args); } finally{ renderRelease(); }
}
async function renderChunkInner({audioBuffer,title,artist,lines,start,seconds,fragmented=false,from=null,totalSeconds=0,audioStart=null,pace=null,footer=null}){
  const win=windowLines(lines,start,seconds);
  const lineOffset=Math.max(0,lines.indexOf(win[0]));
  // Global code-row offset so line numbers don't reset at chunk boundaries.
  let rowOffset=0;
  for(let i=0;i<lineOffset;i++) rowOffset+=countLyricRows(lines[i], i===lines.length-1, i);
  return renderCodeLyrics({audioBuffer,title,artist,lines:win,start,seconds,fragmented,audioStart,pace,footer:footer||'FOXY TECH',
    displayOffset:from==null?0:Math.max(0,start-from),totalSeconds,
    lineOffset,totalLines:lines.length,rowOffset});
}
// WhatsApp (and some players) reject fragmented MP4 ("video unavailable").
// Remux fMP4 -> regular MP4 with moov first (faststart), stream copy only.
export async function remuxFaststart(buf){
  sweepTmp();
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'videeo-'));
  const inp=path.join(dir,'in.mp4'), out=path.join(dir,'out.mp4');
  try{
    fs.writeFileSync(inp,buf);
    await new Promise((res,rej)=>{
      const ff=spawn(ffmpegBin(),['-y','-i',inp,'-map','0:v:0','-map','0:a:0?','-c','copy','-movflags','+faststart',out],{stdio:['ignore','ignore','pipe']});
      let err=''; ff.stderr.on('data',d=>err+=d);
      const killer=setTimeout(()=>ff.kill('SIGKILL'),120000);
      ff.on('error',e=>{clearTimeout(killer);rej(e);});
      ff.on('close',c=>{clearTimeout(killer);c===0?res():rej(new Error('remux failed: '+err.slice(-200)));});
    });
    const outBuf=fs.readFileSync(out);
    if(outBuf.length<10000) throw new Error('remux output too small');
    return outBuf;
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}
export async function stitch(buffers, offsets){
  if(!offsets) throw new Error('stitch needs chunk offsets (fMP4) — or stitch in the browser');
  return remuxFaststart(stitchFmp4(buffers, offsets));
}
export const jsonErr=(e,status=400)=>Response.json({error:String(e?.message||e)},{status});
export const mp4=(buf,name='foxy-codelyrics.mp4')=>new Response(buf,{headers:{'Content-Type':'video/mp4','Content-Disposition':`attachment; filename="${name}"`,'Cache-Control':'no-store'}});
