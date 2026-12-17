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
    const bad = /live|cover|remix|karaoke|sped|slowed|instrumental|reaction|tutorial/i;
    const qn = query.replace(/\s+by\s+/i, ' ').toLowerCase();
    const vscore = v => {
      let sc = 0; const t = (v.title || '').toLowerCase();
      if (bad.test(t)) sc -= 50;
      if (/official audio/.test(t)) sc += 30;
      else if (/official (music )?video/.test(t)) sc += 18;
      else if (/lyric/.test(t)) sc += 6;
      if (/- topic$/i.test(v.author?.name || '')) sc += 25; // auto-generated official audio
      for (const w of qn.split(/\s+/)) if (w.length > 2 && t.includes(w)) sc += 2;
      const d = v.duration?.seconds || 0;
      if (d && (d < 60 || d > 600)) sc -= 20;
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

export async function fetchAudioBuffer(url) {
  const r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error('audio download failed HTTP ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 10000) throw new Error('audio file too small');
  if (buf.length > 60 * 1024 * 1024) throw new Error('audio file too large (60MB max)');
  const head = buf.slice(0, 100).toString('utf8').toLowerCase();
  if (head.includes('<!doctype') || head.includes('<html')) throw new Error('audio API returned a web page, not audio');
  return buf;
}
