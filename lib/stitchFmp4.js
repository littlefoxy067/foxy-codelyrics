// Client/server fMP4 stitch: chunks are fragmented MP4 with identical
// encoder settings (video timescale 1000, audio 48000). Concatenating is
// just: keep ftyp+moov from chunk 0, drop them (and mfra) from the rest,
// and shift each fragment's tfdt decode time by the chunk's offset.
// No re-encode, no upload — this is what avoids Vercel's ~4.5MB request
// body limit that killed /api/stitch on full songs.
const TIMESCALE = { 1: 1000, 2: 48000 }; // trackId -> timescale (set at encode)

function* boxes(buf, start = 0, end = buf.length) {
  let o = start;
  while (o + 8 <= end) {
    let size = buf.readUInt32BE(o);
    const type = buf.toString('ascii', o + 4, o + 8);
    if (size === 1) size = Number(buf.readBigUInt64BE(o + 8));
    if (size < 8 || o + size > end) break;
    yield { type, start: o, size };
    o += size;
  }
}

function patchTfdt(buf, offsetSec) {
  if (!offsetSec) return buf;
  for (const moof of boxes(buf)) {
    if (moof.type !== 'moof') continue;
    for (const traf of boxes(buf, moof.start + 8, moof.start + moof.size)) {
      if (traf.type !== 'traf') continue;
      let trackId = 1, tfdt = null;
      for (const b of boxes(buf, traf.start + 8, traf.start + traf.size)) {
        if (b.type === 'tfhd') trackId = buf.readUInt32BE(b.start + 12);
        if (b.type === 'tfdt') tfdt = b;
      }
      if (!tfdt) continue;
      const add = BigInt(Math.round(offsetSec * (TIMESCALE[trackId] || 1000)));
      if (buf[tfdt.start + 8] === 1) {
        buf.writeBigUInt64BE(buf.readBigUInt64BE(tfdt.start + 12) + add, tfdt.start + 12);
      } else {
        buf.writeUInt32BE((buf.readUInt32BE(tfdt.start + 12) + Number(add)) >>> 0, tfdt.start + 12);
      }
    }
  }
  return buf;
}

// buffers: Buffer[] (node) — offsets: seconds each chunk starts at in final.
// Returns Buffer. In the browser use stitchFmp4Blob below.
export function stitchFmp4(buffers, offsets) {
  const parts = [];
  buffers.forEach((raw, i) => {
    const buf = patchTfdt(Buffer.from(raw), offsets[i] || 0);
    for (const b of boxes(buf)) {
      if (b.type === 'mfra') continue;
      if (i > 0 && (b.type === 'ftyp' || b.type === 'moov')) continue;
      parts.push(buf.subarray(b.start, b.start + b.size));
    }
  });
  return Buffer.concat(parts);
}

// Browser version: ArrayBuffer[] -> Blob, same box surgery with DataView.
export function stitchFmp4Blob(arrayBuffers, offsets) {
  const parts = [];
  arrayBuffers.forEach((ab, i) => {
    const buf = new Uint8Array(ab.slice(0));
    const dv = new DataView(buf.buffer);
    const off = offsets[i] || 0;
    const walk = (start, end, fn) => {
      let o = start;
      while (o + 8 <= end) {
        let size = dv.getUint32(o);
        const type = String.fromCharCode(buf[o + 4], buf[o + 5], buf[o + 6], buf[o + 7]);
        if (size === 1) size = Number(dv.getBigUint64(o + 8));
        if (size < 8 || o + size > end) break;
        fn(type, o, size);
        o += size;
      }
    };
    if (off) walk(0, buf.length, (type, o, size) => {
      if (type !== 'moof') return;
      walk(o + 8, o + size, (t2, o2, s2) => {
        if (t2 !== 'traf') return;
        let trackId = 1, tfdt = -1;
        walk(o2 + 8, o2 + s2, (t3, o3) => {
          if (t3 === 'tfhd') trackId = dv.getUint32(o3 + 12);
          if (t3 === 'tfdt') tfdt = o3;
        });
        if (tfdt < 0) return;
        const add = BigInt(Math.round(off * (TIMESCALE[trackId] || 1000)));
        if (buf[tfdt + 8] === 1) dv.setBigUint64(tfdt + 12, dv.getBigUint64(tfdt + 12) + add);
        else dv.setUint32(tfdt + 12, (dv.getUint32(tfdt + 12) + Number(add)) >>> 0);
      });
    });
    walk(0, buf.length, (type, o, size) => {
      if (type === 'mfra') return;
      if (i > 0 && (type === 'ftyp' || type === 'moov')) return;
      parts.push(buf.subarray(o, o + size));
    });
  });
  return new Blob(parts, { type: 'video/mp4' });
}

// Fast finalize (foxy 2026-12-29 "Finalizing MP4 taking long", Scared of
// the Dark clip): server stitch meant uploading every chunk from the
// phone (2.37MB) and downloading the result (2.37MB) again. The chunks
// already ARE the final samples, so rebuild a regular faststart MP4
// (ftyp+moov+mdat, no moof) right in the browser: parse each fragment's
// trun sample table, copy sample bytes once into a single mdat, and
// write fresh stts/ctts/stss/stsc/stsz/co64 tables. No re-encode, sync
// untouched (validated vs server stitch: identical video frames and
// decoded audio). Throws on anything unexpected; caller falls back to
// the server stitch path.
export function defragmentBlob(arrayBuffers){
  const u8=a=>new Uint8Array(a);
  function boxes(buf,s=0,e=buf.length){const dv=new DataView(buf.buffer,buf.byteOffset,buf.byteLength);const out=[];let o=s;
    while(o+8<=e){let size=dv.getUint32(o);const type=String.fromCharCode(buf[o+4],buf[o+5],buf[o+6],buf[o+7]);
      if(size===1)size=Number(dv.getBigUint64(o+8)); if(size<8||o+size>e)break; out.push({type,start:o,size});o+=size;} return out;}
  const find=(buf,s,e,t)=>boxes(buf,s,e).find(b=>b.type===t);
  const dvOf=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
  const first=u8(arrayBuffers[0]); const ftyp=find(first,0,first.length,'ftyp'); const moov=find(first,0,first.length,'moov');
  if(!ftyp||!moov) throw new Error('bad chunk');
  const tracks=new Map();
  for(const trak of boxes(first,moov.start+8,moov.start+moov.size).filter(b=>b.type==='trak')){
    const tkhd=find(first,trak.start+8,trak.start+trak.size,'tkhd');
    const mdia=find(first,trak.start+8,trak.start+trak.size,'mdia');
    const mdhd=find(first,mdia.start+8,mdia.start+mdia.size,'mdhd');
    const minf=find(first,mdia.start+8,mdia.start+mdia.size,'minf');
    const stbl=find(first,minf.start+8,minf.start+minf.size,'stbl');
    const stsd=find(first,stbl.start+8,stbl.start+stbl.size,'stsd');
    const dv=dvOf(first); const ver=first[tkhd.start+8];
    const trackId=dv.getUint32(tkhd.start+8+(ver===1?20:12));
    const mver=first[mdhd.start+8];
    const timescale=dv.getUint32(mdhd.start+8+(mver===1?20:12));
    // minf header boxes before stbl (vmhd/smhd + dinf)
    const preStbl=boxes(first,minf.start+8,minf.start+minf.size).filter(b=>b.type!=='stbl')
      .map(b=>first.slice(b.start,b.start+b.size));
    tracks.set(trackId,{trackId,timescale,tkhd:first.slice(tkhd.start,tkhd.start+tkhd.size),
      mdhd:first.slice(mdhd.start,mdhd.start+mdhd.size),
      hdlr:(()=>{const h=find(first,mdia.start+8,mdia.start+mdia.size,'hdlr');return first.slice(h.start,h.start+h.size);})(),
      preStbl,stsd:first.slice(stsd.start,stsd.start+stsd.size),samples:[]});
  }
  const mvhdBox=find(first,moov.start+8,moov.start+moov.size,'mvhd');
  const mvhd=first.slice(mvhdBox.start,mvhdBox.start+mvhdBox.size);
  const movieTimescale=dvOf(first).getUint32(mvhdBox.start+8+(first[mvhdBox.start+8]===1?20:12));
  for(const ab of arrayBuffers){
    const buf=u8(ab), dv=dvOf(buf);
    for(const moof of boxes(buf).filter(b=>b.type==='moof')){
      for(const traf of boxes(buf,moof.start+8,moof.start+moof.size).filter(b=>b.type==='traf')){
        const tfhd=find(buf,traf.start+8,traf.start+traf.size,'tfhd');
        const flags=dv.getUint32(tfhd.start+8)&0xffffff; let p=tfhd.start+12;
        const trackId=dv.getUint32(p); p+=4;
        if(flags&0x000001)p+=8; if(flags&0x000002)p+=4;
        let defDur=0,defSize=0,defFlags=0;
        if(flags&0x000008){defDur=dv.getUint32(p);p+=4;}
        if(flags&0x000010){defSize=dv.getUint32(p);p+=4;}
        if(flags&0x000020){defFlags=dv.getUint32(p);p+=4;}
        const track=tracks.get(trackId); if(!track)throw new Error('unknown track '+trackId);
        for(const trun of boxes(buf,traf.start+8,traf.start+traf.size).filter(b=>b.type==='trun')){
          const tflags=dv.getUint32(trun.start+8)&0xffffff; let q=trun.start+12;
          const count=dv.getUint32(q); q+=4;
          let dataOff=null,firstFlags=null;
          if(tflags&0x000001){dataOff=dv.getInt32(q);q+=4;}
          if(tflags&0x000004){firstFlags=dv.getUint32(q);q+=4;}
          if(dataOff==null)throw new Error('trun without data-offset');
          let pos=moof.start+dataOff;
          for(let i=0;i<count;i++){
            let dur=defDur,size=defSize,sflags=(i===0&&firstFlags!=null)?firstFlags:defFlags,cto=0;
            if(tflags&0x000100){dur=dv.getUint32(q);q+=4;}
            if(tflags&0x000200){size=dv.getUint32(q);q+=4;}
            if(tflags&0x000400){sflags=dv.getUint32(q);q+=4;}
            if(tflags&0x000800){cto=dv.getUint32(q);q+=4;}
            if(!size||pos+size>buf.length)throw new Error('sample out of bounds');
            track.samples.push({dur,size,cto,key:!(sflags&0x00010000),data:buf.subarray(pos,pos+size)});
            pos+=size;
          }
        }
      }
    }
  }
  // build boxes
  const box=(type,...parts)=>{let len=8;for(const x of parts)len+=x.length;const out=new Uint8Array(len);
    new DataView(out.buffer).setUint32(0,len);out.set([...type].map(c=>c.charCodeAt(0)),4);
    let o=8;for(const x of parts){out.set(x,o);o+=x.length;}return out;};
  const u32s=arr=>{const o=new Uint8Array(arr.length*4);const d=new DataView(o.buffer);arr.forEach((v,i)=>d.setUint32(i*4,v>>>0));return o;};
  const full=(ver,flags)=>new Uint8Array([ver,(flags>>16)&255,(flags>>8)&255,flags&255]);
  const trackList=[...tracks.values()].sort((a,b)=>a.trackId-b.trackId);
  for(const t of trackList){ if(!t.samples.length)throw new Error('no samples track '+t.trackId);
    t.duration=t.samples.reduce((a,s)=>a+s.dur,0); t.bytes=t.samples.reduce((a,s)=>a+s.size,0); }
  const movieDur=Math.max(...trackList.map(t=>Math.round(t.duration/t.timescale*movieTimescale)));
  // patch mvhd duration
  {const d=new DataView(mvhd.buffer,mvhd.byteOffset,mvhd.byteLength);const ver=mvhd[8];
   if(ver===1)d.setBigUint64(8+24,BigInt(movieDur));else d.setUint32(8+16,movieDur);}
  const buildMoov=mdatDataStart=>{
    let cursor=mdatDataStart; const traks=[];
    for(const t of trackList){
      const chunkOffset=cursor; cursor+=t.bytes;
      const tkhd=t.tkhd.slice(); {const d=new DataView(tkhd.buffer,tkhd.byteOffset,tkhd.byteLength);
        const durMovie=Math.round(t.duration/t.timescale*movieTimescale);
        if(tkhd[8]===1)d.setBigUint64(8+28,BigInt(durMovie));else d.setUint32(8+20,durMovie);}
      const mdhd=t.mdhd.slice(); {const d=new DataView(mdhd.buffer,mdhd.byteOffset,mdhd.byteLength);
        if(mdhd[8]===1)d.setBigUint64(8+24,BigInt(t.duration));else d.setUint32(8+16,t.duration);}
      // stts run-length
      const runs=[]; for(const s of t.samples){const r=runs[runs.length-1];
        if(r&&r[1]===s.dur)r[0]++;else runs.push([1,s.dur]);}
      const stts=box('stts',full(0,0),u32s([runs.length,...runs.flat()]));
      const parts=[t.stsd,stts];
      if(t.samples.some(s=>s.cto)){const cr=[];for(const s of t.samples){const r=cr[cr.length-1];
        if(r&&r[1]===s.cto)r[0]++;else cr.push([1,s.cto]);}
        parts.push(box('ctts',full(0,0),u32s([cr.length,...cr.flat()])));}
      const keys=t.samples.map((s,i)=>s.key?i+1:0).filter(Boolean);
      if(keys.length&&keys.length<t.samples.length)parts.push(box('stss',full(0,0),u32s([keys.length,...keys])));
      parts.push(box('stsc',full(0,0),u32s([1,1,t.samples.length,1])));
      parts.push(box('stsz',full(0,0),u32s([0,t.samples.length,...t.samples.map(s=>s.size)])));
      const co=new Uint8Array(4+4+8);{const d=new DataView(co.buffer);co.set(full(0,0),0);d.setUint32(4,1);d.setBigUint64(8,BigInt(chunkOffset));}
      parts.push(box('co64',co));
      const stbl=box('stbl',...parts);
      const minf=box('minf',...t.preStbl,stbl);
      const mdia=box('mdia',mdhd,t.hdlr,minf);
      traks.push(box('trak',tkhd,mdia));
    }
    return box('moov',mvhd,...traks);
  };
  // moov size independent of offset values (co64 fixed) -> two-pass
  const moovLen=buildMoov(0).length;
  const ftypBytes=first.slice(ftyp.start,ftyp.start+ftyp.size);
  const mdatHeader=8; const dataStart=ftypBytes.length+moovLen+mdatHeader;
  const moovBytes=buildMoov(dataStart);
  const totalBytes=trackList.reduce((a,t)=>a+t.bytes,0);
  const out=new Uint8Array(dataStart+totalBytes);
  out.set(ftypBytes,0); out.set(moovBytes,ftypBytes.length);
  const d=new DataView(out.buffer); d.setUint32(ftypBytes.length+moovLen,totalBytes+8);
  out.set([...'mdat'].map(c=>c.charCodeAt(0)),ftypBytes.length+moovLen+4);
  let o=dataStart; for(const t of trackList)for(const s of t.samples){out.set(s.data,o);o+=s.size;}
  return new Blob([out],{type:'video/mp4'});
}
