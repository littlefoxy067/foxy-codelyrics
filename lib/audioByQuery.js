// Audio by song query, server-side: yt-search resolves candidate videos,
// then the same downloader API the FOXY BOT uses (Wolvarex apix music)
// resolves an MP3. Key comes from WOLF_API_KEY env (set it on Vercel for
// real quota); without it the provider's published shared test key is used
// (5 req/day). The resolved proxy URL needs no key, so chunk renders can
// fetch it directly in parallel without burning resolve quota per chunk.
//
// Resilience (2026-12-29): apix resolve can succeed while its proxy AND
// download URLs 502 for a specific track ("I don't even speak spanish
// lol"), and the old code only ever tried proxyURL || downloadURL, never
// both, never another upload. fetchAudioByQuery now walks, per candidate
// upload of the same recording (duration within 4s of the top pick, so
// the exact-duration lyrics guard in prepare() still decides):
//   apix proxyURL -> apix downloadURL -> apix alternate resolve form
//   -> Casper direct (Foxy Music primary) -> BK9 (Foxy Music fallback)
//   -> next candidate upload.
// Client errors stay plain: no provider URLs, keys or HTTP codes leak.

const BASE = 'https://apix.wolvarex.com/api/music';
const HEADERS = { Referer: 'https://apix.wolvarex.com/', Origin: 'https://apix.wolvarex.com', 'User-Agent': 'Mozilla/5.0' };
const BAD = /live|cover|remix|karaoke|sped|slowed|instrumental|reaction|tutorial|kidz bop|kids version|children/i;

async function searchCandidates(query) {
  const direct = String(query).match(/(?:v=|youtu\.be\/|\/shorts\/|\/live\/)([^&?\/\s]{11})/i)?.[1];
  if (direct) return [{ videoId: direct, title: query, duration: 0 }];
  const { default: yts } = await import('yt-search');
  const { videos } = await yts(query.replace(/\s+by\s+/i, ' '));
  if (!videos?.length) throw new Error('song not found — try "Song by Artist"');
  // Prefer official audio/video, avoid live/cover/remix unless asked.
  const qn = query.replace(/\s+by\s+/i, ' ').toLowerCase();
  const vscore = v => {
    let sc = 0; const t = (v.title || '').toLowerCase();
    const author = (v.author?.name || '').toLowerCase();
    if (BAD.test(t) || BAD.test(author)) sc -= 60;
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
  const ranked = [...videos].sort((a, b) => vscore(b) - vscore(a));
  const top = ranked[0];
  const topDur = top.duration?.seconds || 0;
  const seen = new Set(); const out = [];
  for (const v of ranked) {
    if (!v.videoId || seen.has(v.videoId)) continue;
    const d = v.duration?.seconds || 0;
    // Fallback uploads must be the same recording: same length as the top
    // pick (lyric videos often add a few seconds of intro/outro).
    if (out.length && topDur && d && Math.abs(d - topDur) > 4) continue;
    if (out.length && (BAD.test(v.title || '') || BAD.test(v.author?.name || ''))) continue;
    seen.add(v.videoId);
    out.push({ videoId: v.videoId, title: v.title, duration: d });
    if (out.length >= 6) break;
  }
  return out;
}

async function resolveApix(videoId, form) {
  const key = process.env.WOLF_API_KEY || 'wxa_d_test';
  const u = form === 'url'
    ? `${BASE}/ytmp3-download?url=${encodeURIComponent('https://www.youtube.com/watch?v=' + videoId)}&quality=128kbps&key=${encodeURIComponent(key)}`
    : `${BASE}/ytmp3-download?id=${videoId}&bitrate=128&provider=ytmp3&key=${encodeURIComponent(key)}`;
  const r = await fetch(u, { headers: HEADERS, signal: AbortSignal.timeout(30000) });
  const data = await r.json().catch(() => null);
  if (!data?.success || !(data.proxyURL || data.downloadURL)) return null;
  const urls = [...new Set([data.proxyURL, data.downloadURL].filter(Boolean))];
  return { title: data.title || '', urls };
}

async function resolveBk9(videoId) {
  const canon = 'https://www.youtube.com/watch?v=' + videoId;
  const tries = [
    'https://api.bk9.dev/download/youtube?' + new URLSearchParams({ url: canon, quality: '128kbps', type: 'audio' }),
    'https://api.bk9.dev/download/youtube6?' + new URLSearchParams({ url: canon }),
  ];
  for (const u of tries) {
    try {
      const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(25000) });
      if (!r.ok) continue;
      const data = await r.json().catch(() => null);
      const d = data?.BK9;
      if (!data?.status || !d) continue;
      const url = d.url || d.downloadUrl || d.download?.mp3 || d.download?.audio || '';
      if (typeof url === 'string' && url.startsWith('https://')) return url;
    } catch {}
  }
  return null;
}

export async function resolveAudioByQuery(query) {
  const [pick] = await searchCandidates(query);
  const r = await resolveApix(pick.videoId, 'id');
  if (!r) {
    throw new Error('audio API could not fetch this song' +
      (process.env.WOLF_API_KEY ? '' : ' (shared quota may be used up — set WOLF_API_KEY on Vercel, or paste an audio link / upload)'));
  }
  return { videoId: pick.videoId, title: r.title || pick.title, audioUrl: r.urls[0] };
}

// Full resilient path used by prepare/generate: returns the audio buffer
// plus the URL that actually worked, so chunk renders reuse a live URL.
// Candidates race in parallel per provider pass (sequential walking took
// 111s live when the top uploads 502'd); every candidate is the same
// recording length, and prepare()'s exact-duration guard still decides.
export async function fetchAudioByQuery(query) {
  const candidates = await searchCandidates(query);
  // Race, but prefer higher-ranked candidates: once one succeeds, give
  // better-ranked pending candidates a short grace window to succeed too,
  // so a fast alternate upload never beats the official audio (sync!).
  const race = (jobs) => new Promise(resolve => {
    const results = new Array(jobs.length).fill(undefined);
    let pending = jobs.length, firstHitAt = 0, done = false;
    const finish = () => {
      if (done) return; done = true;
      resolve(results.find(r => r) || null);
    };
    const check = () => {
      if (done) return;
      const hitIdx = results.findIndex(r => r);
      if (hitIdx === 0) return finish();
      if (!pending) return finish();
      if (hitIdx > 0) {
        if (!firstHitAt) {
          firstHitAt = Date.now();
          setTimeout(check, 6000);
        } else if (Date.now() - firstHitAt >= 6000) return finish();
        // Higher-ranked all settled? Then the hit is the best available.
        if (results.slice(0, hitIdx).every(r => r !== undefined)) return finish();
      }
    };
    jobs.forEach((job, i) => Promise.resolve(job).then(
      v => { results[i] = v || null; pending--; check(); },
      () => { results[i] = null; pending--; check(); }));
    if (!jobs.length) finish();
  });
  const tryUrls = async (cand, urls) => {
    for (const url of [...new Set(urls)]) {
      const buffer = await fetchAudioBuffer(url, { attempts: 2, timeoutMs: 30000 });
      return { buffer, audioUrl: url, videoId: cand.videoId, title: cand.title };
    }
    throw new Error('no source');
  };
  // Pass 1: apix (both URLs) for every candidate, raced.
  let hit = await race(candidates.map(async cand => {
    const r = await resolveApix(cand.videoId, 'id');
    if (!r) throw new Error('no resolve');
    cand.title = r.title || cand.title;
    return tryUrls(cand, r.urls);
  }));
  if (hit) return hit;
  // Pass 1b: apix again with fresh resolves (proxy 502s are intermittent
  // per track/instance; a second pass often lands a working URL).
  await new Promise(r => setTimeout(r, 2000));
  hit = await race(candidates.map(async cand => {
    const r = await resolveApix(cand.videoId, 'id');
    if (!r) throw new Error('no resolve');
    cand.title = r.title || cand.title;
    return tryUrls(cand, r.urls);
  }));
  if (hit) return hit;
  // Pass 2: Casper direct, raced.
  hit = await race(candidates.map(cand =>
    tryUrls(cand, [`https://ytv.xcasper.space/api/download/${cand.videoId}?format=mp3&quality=720&bitrate=128`])));
  if (hit) return hit;
  // Pass 3: apix alternate resolve form, raced.
  hit = await race(candidates.map(async cand => {
    const r = await resolveApix(cand.videoId, 'url');
    if (!r) throw new Error('no resolve');
    cand.title = r.title || cand.title;
    return tryUrls(cand, r.urls);
  }));
  if (hit) return hit;
  // Pass 4: BK9, raced.
  hit = await race(candidates.map(async cand => {
    const bk9 = await resolveBk9(cand.videoId);
    if (!bk9) throw new Error('no resolve');
    return tryUrls(cand, [bk9]);
  }));
  if (hit) return hit;
  throw new Error("couldn't fetch this song's audio right now \u2014 try again in a bit, or paste an audio link / upload the file");
}

// Chunk renders each used to download the FULL song from the proxy in
// parallel; the proxy throttles that and returns tiny/error bodies
// ("audio file too small") while other chunks keep rendering. Cache per
// warm instance + in-flight dedupe + retries so one bad fetch can't
// kill a full-song render.
import fs from 'fs'; import os from 'os'; import path from 'path';
import { createHash } from 'crypto';
import { fetchPublicHttpsBuffer, validatePublicHttpsUrl } from './ssrfGuard.js';
const inflight = new Map();
async function fetchOnce(url, timeoutMs = 120000) {
  // Provider URLs are still untrusted input: same SSRF guard as pasted
  // links (https only, public IPs, redirect re-check, streamed cap).
  const { buffer: buf } = await fetchPublicHttpsBuffer(url, { headers: HEADERS, timeoutMs });
  if (buf.length < 10000) throw new Error('audio file too small');
  const head = buf.slice(0, 100).toString('utf8').toLowerCase();
  if (head.includes('<!doctype') || head.includes('<html')) throw new Error('audio API returned a web page, not audio');
  return buf;
}
export async function fetchAudioBuffer(url, { attempts = 4, timeoutMs = 120000 } = {}) {
  await validatePublicHttpsUrl(url); // before cache: blocked URLs never served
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
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const buf = await fetchOnce(url, timeoutMs);
        try {
          fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
          fs.writeFileSync(cacheFile + '.tmp', buf);
          fs.renameSync(cacheFile + '.tmp', cacheFile);
        } catch {}
        return buf;
      } catch (e) {
        last = e;
        if (attempt < attempts - 1) await new Promise(r => setTimeout(r, 700 * (attempt + 1) ** 2));
      }
    }
    throw last;
  })();
  inflight.set(key, job);
  try { return await job; } finally { inflight.delete(key); }
}
