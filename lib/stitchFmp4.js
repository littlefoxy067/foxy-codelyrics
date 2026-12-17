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
