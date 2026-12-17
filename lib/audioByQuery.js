// Audio by song query, server-side: yt-search resolves the video, then the
// same downloader API the FOXY BOT uses (Wolvarex apix music) resolves an
// MP3. Key comes from WOLF_API_KEY env (set it on Vercel for real quota);
// without it the provider's published shared test key is used (5 req/day).
// The resolved proxy URL needs no key, so chunk renders can fetch it
// directly in parallel without burning resolve quota per chunk.

const BASE = 'https://apix.wolvarex.com/api/music';
const HEADERS = { Referer: 'https://apix.wolvarex.com/', Origin: 'https://apix.wolvarex.com', 'User-Agent': 'Mozilla/5.0' };

export async function resolveAudioByQuery(query) {
  let videoId = String(query).match(/(?:v=|youtu\.be\/|\/shorts\/|\/live\/)([^&?\/\s]{11})/i)?.[1];
  let title = query;
  if (!videoId) {
    const { default: yts } = await import('yt-search');
    const { videos } = await yts(query.replace(/\s+by\s+/i, ' '));
    if (!videos?.length) throw new Error('song not found — try "Song by Artist"');
    // Prefer official audio/video, avoid live/cover/remix unless asked.
    const bad = /live|cover|remix|karaoke|sped|slowed|instrumental|reaction|tutorial|kidz bop|kids version|children/i;
    const qn = query.replace(/\s+by\s+/i, ' ').toLowerCase();
    const vscore = v => {
      let sc = 0; const t = (v.title || '').toLowerCase();
      const author = (v.author?.name || '').toLowerCase();
      if (bad.test(t) || bad.test(author)) sc -= 60;
      // Popularity breaks "ordinary"-style ties toward the real original
      // (Alex Warren 525M views) over same-title covers/kids versions.
      sc += Math.min(28, Math.log10(Math.max(10, v.views || 0)) * 3);
      if (author && t.startsWith(author)) sc += 12; // artist's own upload
      if (/official audio/.test(t)) sc += 30;
      else if (/official (music )?video/.test(t)) sc += 18;
      else if (/lyric/.test(t)) sc += 6;
      if (/- topic$/i.test(v.author?.name || '')) sc += 25; // auto-generated official audio
      for (const w of qn.split(/\s+/)) if (w.length > 2 && t.includes(w)) sc += 2;
      const d = v.duration?.seconds || 0;
      // >600s penalty avoided compilations but also rejected legit long
      // worship songs (Nitaamini official = 778s, a 496s version won).
      if (d && (d < 60 || d > 1200)) sc -= 20;
      return sc;
    };
    const pick = [...videos].sort((a, b) => vscore(b) - vscore(a))[0];
    videoId = pick.videoId; title = pick.title;
  }
  const key = process.env.WOLF_API_KEY || 'wxa_d_test';
  const u = `${BASE}/ytmp3-download?id=${videoId}&bitrate=128&provider=ytmp3&key=${encodeURIComponent(key)}`;
  const r = await fetch(u, { headers: HEADERS, signal: AbortSignal.timeout(30000) });
  const data = await r.json().catch(() => null);
  if (!data?.success || !data.downloadURL) {
    throw new Error('audio API could not fetch this song' +
      (process.env.WOLF_API_KEY ? '' : ' (shared quota may be used up — set WOLF_API_KEY on Vercel, or paste an audio link / upload)'));
  }
  return { videoId, title: data.title || title, audioUrl: data.proxyURL || data.downloadURL };
}

// Chunk renders each used to download the FULL song from the proxy in
// parallel; the proxy throttles that and returns tiny/error bodies
// ("audio file too small") while other chunks keep rendering. Cache per
// warm instance + in-flight dedupe + retries so one bad fetch can't
// kill a full-song render.
import fs from 'fs'; import os from 'os'; import path from 'path';
import { createHash } from 'crypto';
const inflight = new Map();
async function fetchOnce(url) {
  const r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error('audio download failed HTTP ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  const cl = +r.headers.get('content-length') || 0;
  if (buf.length < 10000 || (cl && buf.length < cl * 0.95)) throw new Error('audio file too small');
  if (buf.length > 60 * 1024 * 1024) throw new Error('audio file too large (60MB max)');
  const head = buf.slice(0, 100).toString('utf8').toLowerCase();
  if (head.includes('<!doctype') || head.includes('<html')) throw new Error('audio API returned a web page, not audio');
  return buf;
}
export async function fetchAudioBuffer(url) {
  const key = createHash('sha256').update(String(url)).digest('hex');
  const cacheFile = path.join(os.tmpdir(), 'videeo-audio-cache', key + '.audio');
  try {
    const st = fs.statSync(cacheFile);
    if (st.size > 10000 && Date.now() - st.mtimeMs < 30 * 60 * 1000)
      return fs.readFileSync(cacheFile);
  } catch {}
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    let last;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const buf = await fetchOnce(url);
        try {
          fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
          fs.writeFileSync(cacheFile + '.tmp', buf);
          fs.renameSync(cacheFile + '.tmp', cacheFile);
        } catch {}
        return buf;
      } catch (e) {
        last = e;
        if (attempt < 3) await new Promise(r => setTimeout(r, 700 * (attempt + 1) ** 2));
      }
    }
    throw last;
  })();
  inflight.set(key, job);
  try { return await job; } finally { inflight.delete(key); }
}
