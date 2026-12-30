// lib/codeLyrics.js — lyrics typed as big JavaScript filling the screen:
// OLED black, vivid syntax, tilting/whip/float camera with zoom-outs,
// glitch, autocomplete ghost text + popup, error squiggles, smooth scroll,
// one fox at the top, minimal chrome.
// Light Node renderer for small
// panels: LRCLIB synced lines (duration-matched to the actual audio, which
// is what keeps sync honest) + sharp SVG frames piped to ffmpeg-static.
// No Whisper/Playwright/Python.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import sharp from 'sharp';
// Render free = 512MB total: libvips default concurrency/cache + parallel
// frame batches OOM-killed the instance mid-chunk (2026-12-30 Snowman).
// Solare = 5GiB: same pixels/sync, wider frame pipeline. Auto-profile by
// RAM (VIDEEO_BIG=1/0 overrides) so Render fallback stays safe untouched.
const cgroupMem = (() => { try { const v = fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim(); return v === 'max' ? Infinity : +v; } catch { return Infinity; } })();
export const BIG_RENDER = process.env.VIDEEO_BIG ? process.env.VIDEEO_BIG === '1' : Math.min(os.totalmem(), cgroupMem) >= 2 * 1024 ** 3;
try { sharp.concurrency(BIG_RENDER ? 2 : 1); sharp.cache(BIG_RENDER ? { memory: 128, files: 20, items: 100 } : false); } catch {}
import ffmpegPath from 'ffmpeg-static';
import { FONT_B64, FONT_BOLD_B64 } from './fontData.js';

// Vercel has no system fonts -> SVG text renders as tofu boxes.
// Write bundled font + fontconfig to /tmp before first render.
try {
  const fd = path.join(os.tmpdir(), 'foxy-fonts');
  fs.mkdirSync(path.join(fd, 'cache'), { recursive: true });
  fs.writeFileSync(path.join(fd, 'FoxyMono.ttf'), Buffer.from(FONT_B64, 'base64'));
  fs.writeFileSync(path.join(fd, 'FoxyMono-Bold.ttf'), Buffer.from(FONT_BOLD_B64, 'base64'));
  fs.writeFileSync(path.join(fd, 'fonts.conf'), `<?xml version="1.0"?><fontconfig><dir>${fd}</dir><cachedir>${fd}/cache</cachedir><alias><family>FoxyMono</family><prefer><family>DejaVu Sans Mono</family></prefer></alias><match target="pattern"><test qual="any" name="family"><string>monospace</string></test><edit name="family" mode="assign" binding="strong"><string>DejaVu Sans Mono</string></edit></match></fontconfig>`);
  process.env.FONTCONFIG_FILE = path.join(fd, 'fonts.conf');
  process.env.FONTCONFIG_PATH = fd;
} catch {}

export const CLIP_SECONDS = 30;

// ---- /tmp auto-cleanup -----------------------------------------------------
// Every request already rm's its own temp dir in a finally, but a Vercel
// timeout/kill mid-render leaks it, and warm instances keep /tmp between
// requests (512MB cap). Sweep stale videeo temp dirs (never the font
// cache, never a dir an in-flight request is using), throttled to 1/min.
const activeTmp = new Set();
let lastSweep = 0;
export function sweepTmp(maxAgeMs = 10 * 60 * 1000) {
  const now = Date.now();
  if (now - lastSweep < 60 * 1000) return 0;
  lastSweep = now;
  let removed = 0;
  try {
    try { // cached song audio: drop files older than 30min
      const cacheDir = path.join(os.tmpdir(), 'videeo-audio-cache');
      for (const f of fs.readdirSync(cacheDir)) {
        const full = path.join(cacheDir, f);
        try { if (now - fs.statSync(full).mtimeMs > 30 * 60 * 1000) { fs.rmSync(full, { force: true }); removed++; } } catch {}
      }
    } catch {}
    for (const name of fs.readdirSync(os.tmpdir())) {
      if (name === 'videeo-audio-cache') continue;
      if (!/^(foxy-codelyrics-|foxy-probe-|foxy-sil-|videeo-)/.test(name)) continue;
      const full = path.join(os.tmpdir(), name);
      if (activeTmp.has(full)) continue;
      try {
        if (now - fs.statSync(full).mtimeMs > maxAgeMs) {
          fs.rmSync(full, { recursive: true, force: true }); removed++;
        }
      } catch {}
    }
  } catch {}
  return removed;
}
function tmpDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  activeTmp.add(dir);
  return dir;
}
function rmTmp(dir) {
  activeTmp.delete(dir);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

const FPS = 8, W = 720, H = 1280;

function ffmpegBin() {
  return (ffmpegPath && fs.existsSync(ffmpegPath)) ? ffmpegPath : 'ffmpeg';
}

// ---- lyrics ---------------------------------------------------------------

export function parseLrc(lrc) {
  const out = [];
  for (const line of String(lrc || '').split(/\r?\n/)) {
    const stamps = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    const text = line.replace(/\[[^\]]*\]/g, '').trim();
    if (!text) continue;
    for (const s of stamps) out.push({ time: +s[1] * 60 + +s[2], text });
  }
  return out.sort((a, b) => a.time - b.time);
}

const norm = s => String(s || '').replace(/\uFEFF/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

// Duration of an audio buffer via ffmpeg header parse (no ffprobe needed).
export function probeDuration(audioBuffer) {
  return new Promise(resolve => {
    const dir = tmpDir('foxy-probe-');
    const f = path.join(dir, 'in.audio');
    fs.writeFileSync(f, audioBuffer);
    const ff = spawn(ffmpegBin(), ['-i', f], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    ff.stderr.on('data', d => { err += d; });
    ff.on('error', () => { rmTmp(dir); resolve(0); });
    ff.on('close', () => {
      rmTmp(dir);
      const m = err.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
      resolve(m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : 0);
    });
  });
}

// Pick the LRCLIB entry whose duration matches the ACTUAL audio. Different
// releases (album 234s vs official video 263s) carry timestamps seconds
// apart; picking blindly is the classic out-of-sync bug.
// Leading silence in the audio (seconds). Used to verify that a duration
// delta vs the lyrics entry really is intro silence we can offset for,
// not a different recording (longer outro, video intro, live version).
export function probeLeadingSilence(audioBuffer) {
  return new Promise(resolve => {
    if (!audioBuffer?.length) return resolve(0);
    const dir = tmpDir('foxy-sil-');
    const f = path.join(dir, 'in.audio');
    fs.writeFileSync(f, audioBuffer);
    const ff = spawn(ffmpegBin(), ['-i', f, '-af', 'silencedetect=noise=-45dB:d=0.3', '-t', '30', '-f', 'null', '-'],
      { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    ff.stderr.on('data', d => { err += d; });
    ff.on('error', () => { rmTmp(dir); resolve(0); });
    ff.on('close', () => {
      rmTmp(dir);
      const m = err.match(/silence_start:\s*0(?:\.0+)?[\s\S]*?silence_end:\s*([\d.]+)/);
      resolve(m ? +m[1] : 0);
    });
  });
}

// ---- audio alignment ------------------------------------------------------
// Vocal-onset envelope of the actual audio: decode to 16kHz stereo PCM,
// STFT (512 window, 10ms hop), keep the center-panned vocal band
// (mid minus side, 250-3600Hz — voice is center, much backing is wide),
// spectral flux, z-normalized. Line starts of the CORRECT lyrics entry
// land on flux peaks; an entry synced to a different intro edit does not.
function fft512(re, im) {
  const n = 512;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1, cwi = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cwr - im[i + k + len / 2] * cwi;
        const vi = re[i + k + len / 2] * cwi + im[i + k + len / 2] * cwr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        [cwr, cwi] = [cwr * wr - cwi * wi, cwr * wi + cwi * wr];
      }
    }
  }
}

export function vocalFluxEnvelope(audioBuffer) {
  return new Promise(resolve => {
    const dir = tmpDir('foxy-sil-');
    const f = path.join(dir, 'in.audio');
    fs.writeFileSync(f, audioBuffer);
    const ff = spawn(ffmpegBin(), ['-v', 'error', '-i', f, '-ac', '2', '-ar', '16000', '-f', 's16le', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks = [];
    let bytes = 0;
    ff.stdout.on('data', d => { chunks.push(d); bytes += d.length; if (bytes > 96 * 1024 * 1024) ff.kill(); });
    ff.on('error', () => { rmTmp(dir); resolve(null); });
    ff.on('close', () => {
      rmTmp(dir);
      try {
        const buf = Buffer.concat(chunks);
        const samples = Math.floor(buf.length / 4); // stereo s16
        if (samples < 16000 * 10) return resolve(null);
        // 10ms hop at 16kHz; long songs (worship 10min+) use 20ms so
        // prepare stays fast — alignment windows scale with dt.
        const hop = samples > 16000 * 240 ? 320 : 160, win = 512;
        const frames = Math.floor((samples - win) / hop);
        const hann = Array.from({ length: win }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (win - 1)));
        const loBin = 8, hiBin = 115; // 250-3600Hz at 31.25Hz/bin
        let prev = null;
        const flux = new Float32Array(frames);
        const activityRaw = new Float32Array(frames);
        const re = new Float64Array(win), im = new Float64Array(win);
        for (let fr = 0; fr < frames; fr++) {
          const base = fr * hop;
          const mags = [null, null];
          for (let ch = 0; ch < 2; ch++) {
            for (let i = 0; i < win; i++) {
              re[i] = buf.readInt16LE(((base + i) * 2 + ch) * 2) / 32768 * hann[i];
              im[i] = 0;
            }
            fft512(re, im);
            const m = new Float64Array(hiBin - loBin);
            for (let b = loBin; b < hiBin; b++) m[b - loBin] = Math.hypot(re[b], im[b]);
            mags[ch] = m;
          }
          const cur = new Float64Array(hiBin - loBin);
          for (let b = 0; b < cur.length; b++) {
            const mid = (mags[0][b] + mags[1][b]) / 2;
            const side = Math.abs(mags[0][b] - mags[1][b]) / 2;
            cur[b] = Math.log1p(Math.max(0, mid - side) * 30);
          }
          { let a = 0; for (let b = 0; b < cur.length; b++) a += cur[b];
            activityRaw[fr] = a / cur.length; }
          if (prev) {
            let s = 0;
            for (let b = 0; b < cur.length; b++) if (cur[b] > prev[b]) s += cur[b] - prev[b];
            flux[fr] = s;
          }
          prev = cur;
        }
        const sorted = [...flux].sort((a, b) => a - b);
        const cap = sorted[Math.floor(sorted.length * 0.99)] || 1;
        let mean = 0;
        for (let i = 0; i < flux.length; i++) { flux[i] = Math.min(flux[i], cap); mean += flux[i]; }
        mean /= flux.length;
        let sd = 0;
        for (let i = 0; i < flux.length; i++) sd += (flux[i] - mean) ** 2;
        sd = Math.sqrt(sd / flux.length) || 1;
        for (let i = 0; i < flux.length; i++) flux[i] = (flux[i] - mean) / sd;
        // Smoothed vocal-band activity (~0.3s): where the voice is.
        const activity = new Float32Array(frames);
        const half = Math.max(1, Math.round(0.15 / (hop / 16000)));
        let run = 0;
        for (let i = 0; i < frames + half; i++) {
          if (i < frames) run += activityRaw[i];
          if (i - 2 * half - 1 >= 0) run -= activityRaw[i - 2 * half - 1];
          if (i - half >= 0 && i - half < frames)
            activity[i - half] = run / Math.min(frames, 2 * half + 1);
        }
        resolve({ flux, activity, dt: hop / 16000 });
      } catch { resolve(null); }
    });
  });
}

function alignScoreAt(env, times, lag) {
  const { flux, dt } = env;
  let sum = 0, n = 0;
  for (const t of times) {
    const i = Math.floor((t + lag) / dt);
    const winF = Math.max(2, Math.round(0.08 / dt));
    if (i < 0 || i + winF >= flux.length) continue;
    let m = -Infinity;
    for (let k = 0; k < winF; k++) if (flux[i + k] > m) m = flux[i + k];
    sum += m; n++;
  }
  return n >= 5 ? sum / n : -9;
}


const lyricsCache = new Map();
export async function fetchSyncedLyrics(query, audioDuration = 0, extraQuery = '', audioBuffer = null) {
  const cacheKey = (query + '|' + Math.round(audioDuration)).toLowerCase();
  if (lyricsCache.has(cacheKey)) return lyricsCache.get(cacheKey);
  const result = await fetchSyncedLyricsUncached(query, audioDuration, extraQuery, audioBuffer);
  if (result) lyricsCache.set(cacheKey, result);
  return result;
}
async function fetchSyncedLyricsUncached(query, audioDuration = 0, extraQuery = '', audioBuffer = null) {
  // "by" in the query pollutes LRCLIB search (covers/remixes, no official
  // entry), so search several forms and merge candidates.
  const forms = [...new Set([
    query.replace(/\s+by\s+/i, ' '),
    extraQuery,
    query,
    query.split(/\s+by\s+/i)[0],
  ].map(x => String(x || '').trim()).filter(Boolean))];
  const byId = new Map();
  const byIdPlain = new Map();
  await Promise.all(forms.map(async form => {
    try {
      const res = await fetch('https://lrclib.net/api/search?q=' + encodeURIComponent(form), {
        signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'FOXY BOT' },
      });
      if (!res.ok) return;
      const data = await res.json();
      for (const d of (Array.isArray(data) ? data : [])) {
        if (d.syncedLyrics) byId.set(d.id ?? (d.trackName + d.duration), d);
        else if (d.plainLyrics) byIdPlain.set(d.id ?? (d.trackName + d.duration), d);
      }
    } catch {}
  }));
  // Exact-match endpoint: LRCLIB can look up by duration, which is the
  // strongest same-recording signal there is.
  const byParts = query.split(/\s+by\s+/i);
  const hintParts = String(extraQuery || '').split(/\s+-\s+/);
  const exact = byParts.length >= 2
    ? { track: byParts[0].trim(), artist: byParts.slice(1).join(' by ').trim() }
    : hintParts.length >= 2
      ? { artist: hintParts[0].trim(), track: hintParts.slice(1).join(' - ').replace(/\s*\(.*\)\s*$/, '').trim() }
      : null;
  if (audioDuration > 0 && exact?.track && exact?.artist) {
    try {
      const u = 'https://lrclib.net/api/get?track_name=' + encodeURIComponent(exact.track)
        + '&artist_name=' + encodeURIComponent(exact.artist)
        + '&duration=' + Math.round(audioDuration);
      const res = await fetch(u, { signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'FOXY BOT' } });
      if (res.ok) { const d = await res.json();
        if (d?.syncedLyrics) byId.set(d.id ?? (d.trackName + d.duration), d);
        else if (d?.plainLyrics) byIdPlain.set(d.id ?? (d.trackName + d.duration), d); }
    } catch {}
  }
  let hits = [...byId.values()];
  // Synced lyrics ONLY. Plain (unsynced) lyrics used to be timed by
  // estimation and came out out of sync, so that fallback is removed:
  // a plain-only song (e.g. Malengo, Nitaamini) now errors cleanly in
  // prepare() as "videeo not possible" instead of rendering a guess.
  // Plain entries are kept only to name the right song in that error.
  const q0 = norm(query.replace(/\s+by\s+/i, ' '));
  const hint0 = norm(extraQuery);
  const wantTokens = new Set((q0 + ' ' + hint0).split(' ').filter(Boolean));
  const wantJoined = (q0 + hint0).replace(/ /g, '');
  const titleOf = d => {
    let t = norm(d.trackName || d.name);
    const a = norm(d.artistName);
    if (a && t.startsWith(a + ' ')) t = t.slice(a.length + 1);
    return t;
  };
  // Hard title match: LRCLIB search is fuzzy and returns other songs by
  // the same artist; one of those must never win on duration alone
  // (live bug: "Malengo" 497s beat "Nitaamini" 778s over a 496s audio).
  // Require a distinctive title word (>=4 chars if the title has one)
  // in the query or the actual audio title.
  const titleMatches = d => {
    const toks = titleOf(d).split(' ').filter(w => w.length > 2);
    if (!toks.length) return true; // e.g. "XO" — nothing to veto on
    const pool = toks.filter(w => w.length >= 4);
    return (pool.length ? pool : toks).some(w => wantTokens.has(w) || wantJoined.includes(w));
  };
  hits = hits.filter(titleMatches);
  if (!hits.length) {
    const plainHits = [...byIdPlain.values()]
      .filter(d => titleMatches(d) &&
        String(d.plainLyrics).split(/\r?\n/).filter(x => x.trim()).length >= 4)
      // Name the studio entry, not a live/cover one, in the error.
      .sort((x, y) => {
        const pen = d => /remix|live|cover|karaoke|instrumental|sped|slowed|parody|tribute/i
          .test(norm(d.trackName || d.name)) && !/remix|live|cover/i.test(q0) ? 10000 : 0;
        return (pen(x) + Math.abs((x.duration || 0) - audioDuration)) -
               (pen(y) + Math.abs((y.duration || 0) - audioDuration));
      });
    if (!plainHits.length) return null;
    const d = plainHits[0];
    const artist = String(d.artistName || '').replace(/\uFEFF/g, '').trim();
    let title = String(d.trackName || d.name || query).replace(/\uFEFF/g, '').trim();
    if (artist && title.toLowerCase().startsWith(artist.toLowerCase() + ' - '))
      title = title.slice(artist.length + 3);
    return { plainOnly: true, lines: [],
      title: title.replace(/\s*\(.*\)\s*$/, '').trim(), artist,
      duration: d.duration || 0, offset: 0,
      match: { audioDuration: +audioDuration.toFixed(2),
        lyricsDuration: d.duration || 0, durationDiff: null,
        confidence: 'plain-only', estimated: false } };
  }
  // Wrong artist = wrong recording, whatever the duration says. If the
  // user named an artist and entries by that artist exist, only use those.
  if (byParts.length >= 2) {
    const want = norm(byParts.slice(1).join(' by '));
    const sameArtist = hits.filter(d => {
      const a = norm(d.artistName);
      return a && (want.includes(a) || a.includes(want) ||
        want.split(' ').filter(w => w.length > 2 && a.split(' ').includes(w)).length >= 1);
    });
    if (sameArtist.length) hits = sameArtist;
  }
  // Same for version-marked entries (remix/live/cover/duet/...): only
  // use them if the user or the actual audio title asked for that
  // version, or nothing plain exists. Duet/symphony/acoustic matter:
  // "Perfect" solo audio is 259s, the Duet lyrics entry is 260s and
  // beat the solo 263s entry on duration alone — but its merged lines
  // ("Well baby I'm dancing... between my arms" as one line) typed
  // ~6s ahead of the singing. Wrong version = out of sync.
  const asked = norm(query + ' ' + extraQuery);
  const versionMark = /remix|rmx|live|cover|karaoke|instrumental|sped|slowed|piano|backing|parody|tribute|nightcore|reverb|duet|symphony|acoustic|radio edit|version|mix/;
  const plainHits2 = hits.filter(d => {
    const t = norm(d.trackName || d.name);
    const marks = t.match(new RegExp(versionMark, 'g')) || [];
    return marks.every(m => asked.includes(m));
  });
  if (plainHits2.length) hits = plainHits2;
  const q = norm(query.replace(/\s+by\s+/i, ' '));
  // The actual audio's title (e.g. "Alex Warren - Ordinary (Official
  // Video)") names the real artist even when the user typed just
  // "ordinary". Without it, a same-duration cover entry (Kidz Bop Kids,
  // 185s vs Alex Warren 187s) ties on score and wins by list order.
  const hint = norm(extraQuery);
  const hintArtist = norm(String(extraQuery || '').split(/\s+-\s+/)[0]);
  const score = d => {
    let t = norm(d.trackName || d.name);
    const a = norm(d.artistName);
    if (a && t.startsWith(a + ' ')) t = t.slice(a.length + 1);
    let v = 0;
    if (t && q.includes(t)) v += 6;
    else if (t && t.split(' ').filter(w => q.includes(w)).length >= Math.min(3, t.split(' ').length)) v += 2;
    // Title veto (hard-filtered above; kept as scoring safety).
    if (!titleMatches(d)) v -= 100;
    if (a && q.includes(a)) v += 3;
    else if (a && query.split(/\s+by\s+/i).length >= 2) v -= 10; // wrong artist = wrong recording
    if (a && hintArtist && (hintArtist === a || hintArtist.includes(a) || a.includes(hintArtist))) v += 25;
    else if (a && hint && hint.includes(a)) v += 15;
    // Official audio -> official lyrics entry. Without this, Perfect's
    // 257s entry (timestamps ~1.5s early) beat the solo [Official]
    // 263s entry for the 259s official-video audio on duration alone,
    // so the clip typed ahead of the singing while full (263s audio
    // resolve) synced — same song, different entry per resolve.
    if (/official/.test(t)) v += /official/.test(hint) ? 10 : 6;
    // Download-site spam entries (X2Download.com etc.) have junk titles
    // and sloppy timestamps; never prefer them over a clean entry.
    if (/x2download|mp3download|download|\.com|\.net|free mp3/.test(norm(d.trackName || d.name) + ' ' + a)) v -= 30;
    // Cover/kids/tribute acts are never the intended original unless asked.
    if (/kidz bop|kids|children|boyce avenue|cover|tribute|karaoke|performed by|originally performed/.test(a + ' ' + t)
      && !/kidz|kids|children|cover|tribute|karaoke/.test(q + ' ' + hint)) v -= 30;
    if (/remix|rmx|live|cover|karaoke|instrumental|sped|slowed|piano|backing|performed|originally|parody|tribute|nightcore|reverb|duet|symphony|acoustic|version/.test(t)
      && !/remix|live|cover|duet|symphony|acoustic|version/.test(q + ' ' + hint)) v -= 25;
    // Extra featured artist the user/audio didn't name = other version
    // (e.g. artist "Ed Sheeran, Beyoncé" for a solo request).
    const artistParts = String(d.artistName || '').split(/,|&|\bfeat\.?\b|\bfeaturing\b/i)
      .map(x => norm(x)).filter(x => x.length > 2);
    if (artistParts.length > 1 && artistParts.some(x => !(q + ' ' + hint).includes(x))) v -= 20;
    if (audioDuration > 0 && d.duration > 0) {
      const diff = Math.abs(d.duration - audioDuration);
      v += (diff <= 2 ? 40 : diff <= 5 ? 24 : diff <= 10 ? 8 : -Math.min(35, diff))
        + Math.max(0, 6 - diff * 2);
    }
    return v;
  };
  // Audio-verified entry selection. LRCLIB carries several entries with
  // the SAME duration whose timestamps disagree by seconds (Shape of You
  // 263s entries start the first line at 9.86 / 11.0 / 15.82 — different
  // intro edits). Duration+title scoring cannot tell them apart and was
  // picking an entry ~6s early, so every lyric typed before it was sung.
  // Score the top candidates against the actual audio: line starts should
  // land on vocal onsets. Also search a small global lag per candidate
  // (proxy audio carries ~0.4s leading silence the LRC reference may not)
  // and apply it as the offset.
  let hit = hits.sort((x, y) => score(y) - score(x))[0];
  let alignLag = 0, alignScore = null;
  if (audioBuffer?.length) {
    try {
      const env = await vocalFluxEnvelope(audioBuffer);
      if (env) {
        const seen = new Set();
        const cands = [];
        // Dedupe BEFORE capping the pool: LRCLIB returns many duplicate
        // entries (same timestamps, different ids) and a raw top-14
        // slice can be all duplicates, pushing the correct entry out
        // of alignment scoring entirely (Perfect [Official] case).
        for (const d of hits) {
          if (cands.length >= 20) break;
          const ls = parseLrc(d.syncedLyrics);
          if (ls.length < 8) continue;
          const key = `${ls[0].time.toFixed(1)}|${ls[ls.length - 1].time.toFixed(1)}|${ls.length}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const times = ls.map(l => l.time);
          let best = -Infinity, bestLag = 0;
          for (let lag = -0.8; lag <= 0.801; lag += 0.05) {
            const s = alignScoreAt(env, times, lag) - Math.abs(lag) * 0.35;
            if (s > best) { best = s; bestLag = lag; }
          }
          cands.push({ d, align: best, lag: +bestLag.toFixed(2), total: score(d) + best * 12 });
        }
        if (cands.length) {
          cands.sort((a, b) => b.total - a.total);
          hit = cands[0].d;
          alignLag = cands[0].lag;
          alignScore = +cands[0].align.toFixed(2);
        }
      }
    } catch {}
  }
  const lines = parseLrc(hit.syncedLyrics);
  if (!lines.length) return null;
  // Same-recording verification: duration delta is the evidence. Small
  // delta = same recording. A 2-12s delta only earns a timing offset if
  // the audio really starts with that much silence; otherwise the extra
  // length is probably outro/intro content and shifting would BREAK sync.
  let offset = 0, offsetVerified = false;
  const durationDiff = (audioDuration > 0 && hit.duration > 0)
    ? +(audioDuration - hit.duration).toFixed(2) : null;
  if (durationDiff != null && durationDiff > 2 && durationDiff <= 12 && audioBuffer) {
    const silence = await probeLeadingSilence(audioBuffer);
    if (silence >= durationDiff - 1.5 && silence <= durationDiff + 2) {
      offset = +silence.toFixed(2); offsetVerified = true;
    }
  }
  // Alignment lag is measured from the audio itself, so it supersedes the
  // silence heuristic (and applies even when durations match exactly —
  // a trimmed outro can hide extra intro silence).
  if (alignScore != null && Math.abs(alignLag) >= 0.1) {
    offset = +(offset + alignLag).toFixed(2);
    offsetVerified = true;
  }
  const absDiff = durationDiff == null ? null : Math.abs(durationDiff);
  const confidence = absDiff == null ? 'unknown'
    : absDiff <= 2 ? 'exact' : absDiff <= 5 ? 'close'
    : absDiff <= 12 ? (offsetVerified ? 'offset-verified' : 'close-unverified')
    : 'mismatch';
  return {
    title: (() => { let t = String(hit.trackName || hit.name || query).replace(/\uFEFF/g, '');
      const a = hit.artistName || '';
      if (a && t.toLowerCase().startsWith(a.toLowerCase() + ' - ')) t = t.slice(a.length + 3);
      return t.replace(/\s*\(.*\)\s*$/, '').trim(); })(),
    artist: String(hit.artistName || '').replace(/\uFEFF/g, '').trim(),
    duration: hit.duration || 0,
    offset,
    match: { audioDuration: +audioDuration.toFixed(2), lyricsDuration: hit.duration || 0,
      durationDiff, confidence, offsetVerified, alignScore, alignLag,
      estimated: false },
    lines: offset ? lines.map(l => ({ ...l, time: l.time + offset })) : lines,
  };
}

// Every line that sounds inside the clip, including the one already
// playing at clip start. No truncation.
export function chooseClip(lines, duration = 0, startSec = null, title = '') {
  if (!lines.length) return { start: 0, seconds: CLIP_SECONDS, lines: [] };
  let start = startSec, seconds = CLIP_SECONDS, reason = 'chosen start';
  if (start == null) ({ start, seconds, reason } = pickBestClip(lines, duration, { title }));
  const maxStart = Math.max(0, (duration || start + seconds) - seconds);
  start = Math.min(start, maxStart);
  let win = lines.filter(l => l.time < start + seconds && (lines[lines.indexOf(l) + 1]?.time ?? l.time + 4) > start);
  if (win.length < 4) {
    start = Math.max(0, lines[0].time - 0.4); seconds = CLIP_SECONDS;
    win = lines.filter(l => l.time < start + seconds && (lines[lines.indexOf(l) + 1]?.time ?? l.time + 4) > start);
  }
  return { start, seconds, reason, lines: win };
}

// Syllable estimate for sung-pace timing.
export function syllables(word) {
  const w = String(word).toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 1;
  let n = (w.match(/[aeiouy]+/g) || []).length;
  if (w.endsWith('e') && n > 1) n--;
  return Math.max(1, n);
}

// The song's own sung pace (syllables/sec), from its denser lines where
// the gap to the next line is mostly singing, not breath/instrumental.
export function songPace(lines) {
  const rates = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    const gap = lines[i + 1].time - lines[i].time;
    if (gap < 1 || gap > 6) continue;
    const syl = lines[i].text.split(/\s+/).reduce((a, w) => a + syllables(w), 0);
    rates.push(syl / gap);
  }
  if (!rates.length) return 4;
  rates.sort((a, b) => a - b);
  const p80 = rates[Math.floor(rates.length * 0.8)];
  return Math.max(2.6, Math.min(6.5, p80));
}

// Word timings inside a line. The old version spread words over 92% of
// the gap to the next line — but that gap includes breaths and
// instrumental beats, so on slow songs typing ran at 1.3 words/sec while
// the singer was already a line ahead ("everything out of sync").
// Now the span is the estimated SUNG duration (syllables / song pace),
// capped by the gap, and words are weighted by syllables.
export function wordTimings(line, nextTime, pace = 4) {
  const words = line.text.split(/\s+/).filter(Boolean);
  const gap = Math.max(0.5, (nextTime ?? line.time + 4) - line.time);
  const syl = words.map(syllables);
  const totalSyl = syl.reduce((a, b) => a + b, 0) || 1;
  // Pace alone finishes stretched ballad lines seconds before the
  // singer (held notes), which also reads as out of sync. On long
  // gaps, typing should cover most of the gap, not race ahead.
  const sung = Math.max(0.6, totalSyl / pace * 1.15, words.length * 0.28,
    gap > 3 ? gap * 0.72 : 0);
  const span = Math.min(gap * 0.94, sung);
  let t = line.time;
  return words.map((w, i) => {
    // Last word often held — give it a little extra of the span.
    const weight = syl[i] + (i === words.length - 1 ? 0.6 : 0);
    const dur = span * weight / (totalSyl + 0.6);
    const out = { w, start: t, end: t + dur };
    t += dur;
    return out;
  });
}

// Chorus detection — only when CONFIDENT: a block of >=3 consecutive lines
// that repeats verbatim (normalized) at least twice, covering <=60% of the
// song. Anything weaker stays unmarked, so verses never get chorus styling
// by accident. Returns ranges + marks lines with chorus:true.
export function detectChorus(lines) {
  const key = l => norm(l.text);
  const keys = lines.map(key);
  let best = null;
  for (let len = Math.min(12, lines.length); len >= 3; len--) {
    const seen = new Map();
    for (let i = 0; i + len <= lines.length; i++) {
      const sig = keys.slice(i, i + len).join('|');
      if (sig.replace(/\|/g, '').length < 20) continue;
      if (!seen.has(sig)) seen.set(sig, []);
      seen.get(sig).push(i);
    }
    for (const starts of seen.values()) {
      const nonOverlap = starts.filter((v, i) => i === 0 || v >= starts[i - 1] + len);
      if (nonOverlap.length >= 2) {
        const covered = nonOverlap.length * len;
        if (covered <= lines.length * 0.6 && (!best || covered > best.covered))
          best = { len, starts: nonOverlap, covered };
      }
    }
    if (best && len <= best.len) break;
  }
  if (!best) return { ranges: [], lines };
  const marked = lines.map((l, i) => best.starts.some(st => i >= st && i < st + best.len) ? { ...l, chorus: true } : l);
  return {
    ranges: best.starts.map(st => ({ from: lines[st].time, to: lines[Math.min(lines.length - 1, st + best.len - 1)].time, startLine: st, lines: best.len })),
    lines: marked,
  };
}

// Best clip window: land on the chorus hook, not a blind % of the song.
// Candidates are scored; chorus occurrences win by design, with a short
// pre-chorus lead-in when it builds into the drop, and the end snapped to
// a line boundary (ideally the chorus ending) so the clip never cuts a
// line in half. Seconds flex 22–38 around the 30s target to make that
// landing clean. No confident chorus -> best scored hook window
// (repeated lines, title words, density, position, no instrumental gaps).
export function pickBestClip(lines, duration = 0, { clipSeconds = CLIP_SECONDS, title = '' } = {}) {
  const ls = [...(lines || [])].filter(l => l && isFinite(l.time)).sort((a, b) => a.time - b.time);
  if (!ls.length) return { start: 0, seconds: clipSeconds, reason: 'start' };
  const dur = duration > 0 ? duration : (ls[ls.length - 1].time + 4);
  if (dur <= clipSeconds + 5) return { start: 0, seconds: +dur.toFixed(2), reason: 'full song fits' };
  const lineEnd = i => {
    const next = ls[i + 1]?.time;
    if (next == null) return Math.min(dur, ls[i].time + 4);
    return Math.min(dur, next - ls[i].time <= 9 ? next : ls[i].time + 4.5);
  };
  const counts = new Map();
  for (const l of ls) counts.set(norm(l.text), (counts.get(norm(l.text)) || 0) + 1);
  const titleWords = new Set(norm(title).split(' ').filter(w => w.length > 2));
  // End boundary closest to target, within [minS, maxS] seconds of start.
  const snapEnd = (start, preferEnd = null) => {
    if (preferEnd != null && preferEnd - start >= 18 && preferEnd - start <= 38)
      return Math.min(dur, preferEnd + 0.6);
    let best = null;
    for (let i = 0; i < ls.length; i++) {
      const e = lineEnd(i), s = e - start;
      if (s < 22 || s > 38) continue;
      const score = -Math.abs(s - clipSeconds) * 2 - (s < clipSeconds ? 1.5 : 0);
      if (!best || score > best.score) best = { end: e + 0.4, score };
    }
    return Math.min(dur, best ? best.end : start + clipSeconds);
  };
  const finish = (start, end, reason, score) => {
    start = Math.max(0, start); end = Math.min(dur, end);
    if (end - start < 20) start = Math.max(0, end - clipSeconds);
    return { start: +start.toFixed(2), seconds: +(end - start).toFixed(2), reason, score };
  };
  const candidates = [];
  const { ranges } = detectChorus(ls);
  ranges.forEach((r, occ) => {
    const cStart = ls[r.startLine].time;
    const cEnd = lineEnd(Math.min(ls.length - 1, r.startLine + r.lines - 1));
    const starts = [{ at: cStart - 0.4, lead: 0 }];
    const prev = ls[r.startLine - 1];
    if (prev && cStart - prev.time >= 1.5 && cStart - prev.time <= 8)
      starts.push({ at: prev.time - 0.4, lead: cStart - prev.time });
    for (const s of starts) {
      const end = snapEnd(s.at, cEnd);
      let score = 100 + (occ === 1 ? 10 : occ === 0 ? 6 : 3);
      if (Math.abs(end - 0.6 - cEnd) < 1.2) score += 15;      // ends as chorus ends
      if (s.lead) score += 5;                                  // build into the drop
      if (s.at < 10) score -= 6;                               // intro chorus, less hooky
      score -= Math.abs((end - s.at) - clipSeconds) * 0.8;
      const inClip = ls.filter(l => l.chorus && l.time >= s.at && l.time < end).length;
      score += Math.min(12, inClip * 1.5);
      candidates.push(finish(s.at, end, 'chorus hook', score));
    }
  });
  // Generic hook windows (also the fallback when no chorus is confident).
  for (let i = 0; i < ls.length; i++) {
    const start = ls[i].time - 0.4;
    if (start < 6 || start > dur - 20) continue;
    const end = snapEnd(start);
    const win = ls.filter(l => l.time >= start && l.time < end);
    if (win.length < 4) continue;
    const repeated = win.filter(l => counts.get(norm(l.text)) > 1).length / win.length;
    const words = win.reduce((a, l) => a + l.text.split(/\s+/).length, 0);
    const titleHits = win.filter(l => norm(l.text).split(' ').some(w => titleWords.has(w))).length;
    let maxGap = 0;
    for (let j = 1; j < win.length; j++) maxGap = Math.max(maxGap, win[j].time - win[j - 1].time);
    const pos = start / dur;
    let score = repeated * 45 + Math.min(15, words / 6) + titleHits * 7
      + (pos >= 0.2 && pos <= 0.65 ? 12 : pos < 0.2 ? 2 : -8)
      - Math.abs((end - start) - clipSeconds);
    if (maxGap > 7) score -= (maxGap - 7) * 3;                 // instrumental hole
    if (end > dur - 4) score -= 6;                             // outro fade
    candidates.push(finish(start, end, repeated > 0.35 ? 'repeated hook' : 'best section', score));
  }
  candidates.sort((a, b) => b.score - a.score);
  const { score, ...best } = candidates[0] || finish(ls[0].time - 0.4, ls[0].time + clipSeconds, 'start', 0);
  return best;
}

export const CHORUS_CARD_SECONDS = 15;
export function pickChorusCard(lines, duration = 0, { cardSeconds = CHORUS_CARD_SECONDS } = {}) {
  const ls = [...(lines || [])].filter(l => l && isFinite(l.time)).sort((a, b) => a.time - b.time);
  if (!ls.length) return null;
  const dur = duration > 0 ? duration : (ls[ls.length - 1].time + 4);
  const { ranges } = detectChorus(ls);
  if (!ranges.length) return null;
  const lineEnd = i => {
    const next = ls[i + 1]?.time;
    if (next == null) return Math.min(dur, ls[i].time + 4);
    return Math.min(dur, next - ls[i].time <= 9 ? next : ls[i].time + 4.5);
  };
  let best = null;
  ranges.forEach((r, occ) => {
    for (let s = r.startLine; s < r.startLine + r.lines; s++) {
      const start = Math.max(0, ls[s].time - 0.4);
      for (let e = s; e < Math.min(ls.length, r.startLine + r.lines + 2); e++) {
        const end = lineEnd(e), span = end - start;
        if (span < cardSeconds - 4 || span > cardSeconds + 3.5) continue;
        let score = -Math.abs(span - cardSeconds) * 3;
        if (s === r.startLine) score += 6;          // start on the chorus drop
        score += occ === 1 ? 4 : occ === 0 ? 2 : 1; // later repeat = full band
        score -= (s - r.startLine) * 0.4;           // earlier chorus lines first
        if (!best || score > best.score)
          best = { start: +start.toFixed(2), seconds: +span.toFixed(2), reason: 'chorus card',
            occurrence: occ, startLine: s, endLine: e, confident: true, score };
      }
    }
  });
  if (!best) { // chorus shorter than the window: take the whole block
    const r = ranges[ranges.length > 1 ? 1 : 0];
    const start = Math.max(0, ls[r.startLine].time - 0.4);
    const end = lineEnd(Math.min(ls.length - 1, r.startLine + r.lines - 1));
    best = { start: +start.toFixed(2), seconds: +Math.min(cardSeconds, end - start).toFixed(2),
      reason: 'chorus card', occurrence: ranges.indexOf(r), startLine: r.startLine,
      endLine: r.startLine + r.lines - 1, confident: true, score: 0 };
  }
  const { score, ...card } = best;
  return card;
}


// Wrapped code rows a finished lyric line occupies (wrap at 27 chars,
// mirroring frameSvg) so chunk renders can offset row numbering.
// Framing/counting only — sync and timing untouched.
export function countLyricRows(line, isLastLine = false, lineIdx = 99) {
  const words = String(line?.text || '').split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  // JS transform adds roughly: indent 2 + '.'/'('/','/');' punctuation.
  let rows = 1, len = 2;
  words.forEach((w, i) => {
    const add = w.replace(/[^\p{L}\p{N}']/gu, '').length + (i === 0 ? 0 : 2);
    if (len + add > 27 && i > 0) { rows++; len = 4 + add; }
    else len += add;
  });
  return rows;
}

// ---- frame rendering --------------------------------------------------------

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export function frameSvg({ title, artist, lines, start, t, clipSeconds = CLIP_SECONDS, displayOffset = 0, lineOffset = 0, totalLines = 0, pace = null, footer = 'FOXY TECH' }) {
  const sungPace = pace || songPace(lines);
  const abs = start + t;
  const tq = Math.floor(t * 5) / 5;
  let cur = -1;
  lines.forEach((l, i) => { if (l.time <= abs) cur = i; });
  const nextOf = i => lines[i + 1]?.time ?? (lines[i].time + 4);
  const progress = Math.min(1, (tq + displayOffset) / clipSeconds);
  const dt = t + displayOffset; const mm = String(Math.floor(dt / 60)).padStart(2, '0'), ss = String(Math.floor(dt % 60)).padStart(2, '0');
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, f) => a + (b - a) * f;
  const easeOut = f => 1 - Math.pow(1 - clamp(f, 0, 1), 3);
  const easeInOut = f => { f = clamp(f, 0, 1); return f < 0.5 ? 4 * f * f * f : 1 - Math.pow(-2 * f + 2, 3) / 2; };
  const easeOutBack = f => { f = clamp(f, 0, 1); const c = 1.70158; return 1 + (c + 1) * Math.pow(f - 1, 3) + c * Math.pow(f - 1, 2); };
  const C = { kw:'#ff7edb', fn:'#37e6ff', var:'#a6e86b', str:'#ffd479', punct:'#8be9fd', comment:'#546e7a', subj:'#ff8fab', num:'#ffb86b' };
  const FONT = 37, CHAR = 22.2, ROW_H = 54, CODE_X = 78, BASE_Y = 210;
  const trunc = (s,n)=>s.length>n?s.slice(0,n-1)+'…':s;
  const clean = w => String(w).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}']+$/gu,'');
  const ident = (w, cap=false) => {
    let s = clean(w).replace(/['’]/g,'').replace(/-(\w)/g,(_,c)=>c.toUpperCase());
    s = s.replace(/[^\p{L}\p{N}_$]/gu,'');
    if (!s) s = 'x';
    if (/^\d/.test(s)) return s;
    // camelCase multiword handled by caller; single word: keep lower, cap if asked
    return cap ? s[0].toUpperCase()+s.slice(1) : s[0].toLowerCase()+s.slice(1);
  };
  const camelJoin = ws => ws.map((w,i)=>ident(w, i>0)).join('');
  const titleFn = camelJoin(String(title||'song').split(/\s+/).filter(Boolean).slice(0,3)) || 'song';
  const fileTab = trunc(titleFn, 14) + '.ts';

  // Transform a lyric line into JS tokens. Every lyric word appears once,
  // in order, as subject/verb/argument/string, typed at its word timing:
  //   i.love(you, "forever");  please.dontCry(no.tears(now));
  //   you.are(my.home);  return my.snowman + me;
  function jsTokens(typed, lineIdx) {
    const toks = [];
    const push = (wd, text, color, pre='', post='') => toks.push({ wd, text, color, pre, post });
    if (!typed.length) return toks;
    const isLastLine = lineIdx === lines.length - 1;
    if (isLastLine && typed.length >= 3 && lineIdx > 2) {
      push(null, 'return ', C.kw);
      push(typed[0], ident(typed[0].w), C.subj);
      for (let j=1;j<typed.length-1;j++) push(typed[j], ident(typed[j].w), C.var, '.');
      push(typed[typed.length-1], ident(typed[typed.length-1].w), C.var, ' + ', ';');
      return toks;
    }
    // Split into clauses at conjunctions / commas: each clause becomes
    // one statement, like the reference (yes.lets.hit(...); and.live...).
    const clauses=[[]];
    typed.forEach((wd,idx)=>{
      const w=clean(wd.w).toLowerCase();
      const remain=typed.length-idx;
      if (idx>=3 && remain>=2 && ['and','where','but','so','its',"it's"].includes(w)) clauses.push([]);
      clauses[clauses.length-1].push(wd);
    });
    for (const clause of clauses.filter(c=>c.length)) {
      // Merge don't/can't/won't + verb -> dontCry
      const units=[]; // {wds:[], text}
      for (let i=0;i<clause.length;i++) {
        const w=clean(clause[i].w).toLowerCase().replace(/['’]/g,'');
        if (['dont','cant','wont','isnt','didnt'].includes(w) && i+1<clause.length) {
          units.push({ wds:[clause[i],clause[i+1]], text: w+ident(clause[i+1].w,true) }); i++;
        } else units.push({ wds:[clause[i]], text: ident(clause[i].w) });
      }
      const emit=(unit,color,pre='',post='')=>{
        // attach token to last wd of unit so typing completes with it;
        // earlier wds get zero-width marker via same text split
        if (unit.wds.length===2) {
          const cut=unit.text.length-ident(unit.wds[1].w,true).length;
          push(unit.wds[0], unit.text.slice(0,cut), color, pre, '');
          push(unit.wds[1], unit.text.slice(cut), color, '', post);
        } else push(unit.wds[0], unit.text, color, pre, post);
      };
      const n=units.length;
      if (n===1){ emit(units[0],C.subj,'','();'); continue; }
      if (n===2){ emit(units[0],C.subj); emit(units[1],C.fn,'.','();'); continue; }
      emit(units[0],C.subj);
      emit(units[1],C.fn,'.','(');
      const args=units.slice(2);
      if (args.length===1) emit(args[0],C.var);
      else if (args.length===2) {
        const last=clean(args[1].wds[0].w);
        if (/^(forever|home|now|baby)$/i.test(last)) { emit(args[0],C.var); push(args[1].wds[0],`"${last}"`,C.str,', '); }
        else { emit(args[0],C.var); const u=args[1]; push(u.wds[0],ident(u.wds[0].w),C.var,'.'); }
      } else if (args.length===3) {
        emit(args[0],C.var); emit(args[1],C.fn,'.','('); emit(args[2],C.var,'',')');
      } else {
        emit(args[0],C.var);
        const rest=args.slice(1);
        rest.forEach((u,k)=>{
          const w=clean(u.wds[0].w)||u.wds[0].w;
          push(u.wds[0],(k===0?'"':'')+w+(k===rest.length-1?'"':''),C.str,k===0?', ':' ');
        });
      }
      toks[toks.length-1].post += ');';
    }
    return toks;
  }

  const rows = [];
  const pushRow = (chunks, opts={}) => rows.push({ chunks, ...opts });
  pushRow([['async function ',C.kw],[titleFn,C.fn],['(',C.punct],['you',C.var],[') {',C.punct]], { fade:0.5 });
  let activeFirstRow=-1, activeWordRow=-1, prevFocusRow=rows.length-1, cursor=null, bigWord='';
  const activeRowsIdx=[];
  lines.forEach((l,i)=>{
    if (i > cur+3) return;
    const words = wordTimings(l, nextOf(i), sungPace);
    const active=i===cur, done=i<cur, future=i>cur;
    const typed = words.map(wd=>{
      if (future) return {...wd, shown:wd.w, state:'future'};
      if (done || abs>=wd.end) return {...wd, shown:wd.w, state:'done'};
      if (abs<=wd.start) return {...wd, shown:'', state:'todo'};
      const frac=(abs-wd.start)/Math.max(0.05,(wd.end-wd.start)*0.55);
      return {...wd, shown:wd.w.slice(0,Math.max(1,Math.ceil(wd.w.length*frac))), state:'now'};
    });
    const dist=cur-i;
    const fade = active?1:future?0:dist===1?0.42:dist===2?0.24:0.13;
    if (active){ prevFocusRow=rows.length-1; activeFirstRow=rows.length; }
    const toks = jsTokens(typed, i);
    // Wrap tokens into rows (indent continuation like reference)
    let row=[], len=2;
    const flush=()=>{ if(row.length){ pushRow(row,{active,lyric:i,fade}); if(active)activeRowsIdx.push(rows.length-1); row=[]; len=4; } };
    row.push(['  ',C.punct]); len=2;
    for (const tk of toks) {
      const full = tk.pre + tk.text + tk.post;
      if (len + full.length > 27 && row.length>1) { flush(); row.push(['    ',C.punct]); }
      if (!tk.wd) { row.push([tk.text, tk.color]); len+=tk.text.length; continue; }
      const st = tk.wd.state;
      if (st==='todo') { /* not typed yet: reserve nothing, cursor waits */ continue; }
      // partial typing: show proportional slice of transformed text
      let shownText = tk.text;
      if (st==='now') {
        const frac = tk.wd.w.length ? tk.wd.shown.length/tk.wd.w.length : 1;
        shownText = tk.text.slice(0, Math.max(1, Math.ceil(tk.text.length*frac)));
      }
      const isNow = st==='now';
      const lastStarted = active && !typed.slice(typed.indexOf(tk.wd)+1).some(x=>x.state!=='todo');
      if (tk.pre) row.push([tk.pre, C.punct]);
      row.push([shownText, isNow?'#ffffff':(l.chorus && tk.color===C.var?'#ffb347':tk.color), isNow]);
      if (st==='done' && tk.post) row.push([tk.post, C.punct]);
      len += full.length;
      if (active && lastStarted) {
        activeWordRow = rows.length;
        const used = row.reduce((a,c)=>a+c[0].length,0);
        cursor = { row: rows.length, chars: used };
        if (l.chorus) bigWord = clean(tk.wd.w);
      }
    }
    flush();
  });
  if (cur>=lines.length-1 && lines.length) pushRow([['}',C.punct]],{fade:0.35});
  if (activeWordRow<0) activeWordRow=Math.max(0,activeFirstRow);
  const curLine = cur>=0?lines[cur]:null;
  const lineAge = curLine?Math.max(0,abs-curLine.time):t;
  const lineAgeQ = Math.floor(lineAge*5)/5;
  const inChorus = !!curLine?.chorus;
  // 3D tilted plane camera: yaw/pitch sway, zoom settle per line
  const dir = cur%2===0?1:-1;
  const whipF = easeOutBack(lineAgeQ/0.5);
  const angle = lerp(-dir*2.6, dir*2.2, whipF) + Math.sin(tq*0.7)*0.5;
  const skew = angle*0.55 + Math.sin(tq*0.5)*1.2;
  const scale = (curLine ? (inChorus?1.06:1.02)+(inChorus?0.16:0.11)*Math.exp(-lineAgeQ*2.6) : 1.14-0.12*easeOut(tq/1.2)) + Math.sin(tq*1.4)*0.006;
  const floatX=Math.sin(tq*0.9)*9, floatY=Math.sin(tq*1.1+1)*10;
  const focusY=640;
  const scrollTarget=curLine?focusY-(BASE_Y+activeWordRow*ROW_H):30;
  const scrollPrev=curLine?focusY-(BASE_Y+prevFocusRow*ROW_H):30;
  const scroll=lerp(scrollPrev,scrollTarget,easeInOut(lineAgeQ/0.55));
  const cam=`translate(${(360+floatX).toFixed(1)} ${(660+floatY).toFixed(1)}) scale(${scale.toFixed(4)} ${(scale*0.985).toFixed(4)}) rotate(${angle.toFixed(3)}) skewY(${skew.toFixed(3)}) translate(-360 -660) translate(0 ${scroll.toFixed(1)})`;
  const rowY=idx=>BASE_Y+idx*ROW_H;
  const renderRow=(r,idx)=>{
    const y=rowY(idx);
    if (y+scroll<20||y+scroll>1260) return '';
    let x=CODE_X; const tspans=r.chunks.map(([txt,c,isNow])=>{
      const s=`<tspan fill="${c}"${isNow?' font-weight="bold" filter="url(#wordGlow)"':''}>${esc(txt)}</tspan>`;
      x+=txt.length*CHAR; return s;
    }).join('');
    const num = idx+1;
    return `<text x="34" y="${y}" font-family="FoxyMono" font-size="19" fill="#3d4a63" opacity="${(r.fade??1)*0.9}">${num}</text><text x="${CODE_X}" y="${y}" font-family="FoxyMono" font-size="${FONT}" xml:space="preserve" opacity="${r.fade??1}">${tspans}</text>`;
  };
  const code=rows.map(renderRow).join('\n');
  // Active line highlight band across the plane (reference)
  let band='';
  if (cursor) {
    const y=rowY(cursor.row);
    band=`<rect x="-40" y="${y-40}" width="800" height="56" fill="#7dd3fc" opacity="0.13"/><rect x="-40" y="${y-40}" width="800" height="2" fill="#7dd3fc" opacity="0.25"/>`;
  }
  let cursorSvg='';
  if (cursor) {
    const cx=CODE_X+cursor.chars*CHAR, cy=rowY(cursor.row);
    const blink = Math.floor(t*2.2)%2===0?1:0.25;
    cursorSvg=`<rect x="${(cx+2).toFixed(1)}" y="${cy-34}" width="9" height="46" rx="3" fill="#a5f3fc" opacity="${0.35*blink}" filter="url(#cursorGlow)"/><rect x="${(cx+4).toFixed(1)}" y="${cy-33}" width="4.5" height="44" fill="#ffffff" opacity="${blink}"/>`;
  }
  // Snow / dust particles
  const particles=Array.from({length:70},(_,k)=>{
    const px=(k*137.5 + Math.sin(tq*0.6+k)*14)%720;
    const py=((k*211.3 + tq*(14+(k%5)*5))%1280);
    const r=1+(k%3)*0.9, op=0.12+((k*7)%10)/38;
    return `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${r}" fill="#cfe9ff" opacity="${op.toFixed(2)}"/>`;
  }).join('');
  // Chorus big word moment
  let big='';
  const showBig = inChorus && bigWord && lineAge<1.1;
  if (showBig) {
    const f=clamp(lineAge/1.1,0,1), op=Math.sin(f*Math.PI)*0.96;
    const fs = bigWord.length>7?92:bigWord.length>4?128:168;
    big=`<rect width="${W}" height="${H}" fill="#050914" opacity="${(0.55*Math.sin(f*Math.PI)).toFixed(3)}"/><text x="360" y="680" text-anchor="middle" font-family="FoxyMono" font-size="${fs}" font-weight="bold" fill="#fff7e0" opacity="${op.toFixed(3)}" filter="url(#bigGlow)">${esc(bigWord)}</text>`;
  }
  const footerText=String(footer||'').replace(/\s+/g,' ').trim().slice(0,24)||'FOXY TECH';
  const eq=Array.from({length:18},(_,k)=>{
    const h=8+Math.abs(Math.sin(tq*6+k*1.35))*(10+22*Math.exp(-lineAgeQ*2.5));
    return `<rect x="${486+k*11}" y="${(1238-h).toFixed(1)}" width="6" height="${h.toFixed(1)}" rx="3" fill="${k%3?'#00e5ff':'#ff7a18'}" opacity="0.9"/>`;
  }).join('');
  return `<svg xml:space="preserve" width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
<defs>
<radialGradient id="glowA" cx="18%" cy="8%" r="65%"><stop offset="0%" stop-color="#123a5c" stop-opacity="0.9"/><stop offset="100%" stop-color="#000000" stop-opacity="0"/></radialGradient>
<radialGradient id="glowB" cx="92%" cy="88%" r="60%"><stop offset="0%" stop-color="#3b1454" stop-opacity="0.85"/><stop offset="100%" stop-color="#000000" stop-opacity="0"/></radialGradient>
<filter id="wordGlow" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="3.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
<filter id="cursorGlow" x="-200%" y="-60%" width="500%" height="220%"><feGaussianBlur stdDeviation="7"/></filter>
<filter id="bigGlow" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="9" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
</defs>
<rect width="${W}" height="${H}" fill="#02040a"/>
<rect width="${W}" height="${H}" fill="url(#glowA)"/>
<rect width="${W}" height="${H}" fill="url(#glowB)"/>
${particles}
<g transform="${cam}">
${band}
${code}
${cursorSvg}
</g>
${big}
<rect width="${W}" height="92" fill="#07080c" opacity="0.97"/>
<rect x="26" y="18" width="190" height="40" rx="9" fill="#131a2c"/>
<text x="42" y="45" font-family="FoxyMono" font-size="19" fill="#7dd3fc">TS</text>
<text x="78" y="45" font-family="FoxyMono" font-size="20" fill="#e6edf7">${esc(fileTab)}</text>
<rect x="226" y="18" width="170" height="40" rx="9" fill="#0b0f1a"/>
<text x="242" y="45" font-family="FoxyMono" font-size="19" fill="#facc15">{ }</text>
<text x="288" y="45" font-family="FoxyMono" font-size="20" fill="#8b9bb4">beat.json</text>
<text x="686" y="82" text-anchor="end" font-family="FoxyMono" font-size="16" fill="#8b9bb4">${esc(trunc(`${title} — ${artist}`,32))}</text>
<text x="34" y="82" font-family="FoxyMono" font-size="16" fill="#546e7a">${esc(fileTab)} &gt; f ${esc(titleFn)}</text>
<rect x="0" y="92" width="${W}" height="2" fill="#ff7a18" opacity="0.55"/>
<rect x="0" y="1196" width="${W}" height="84" fill="#000000" opacity="0.94"/>
<text x="34" y="1246" font-family="FoxyMono" font-size="21" fill="#8b9bb4">${mm}:${ss} · line ${Math.max(1,cur+1+lineOffset)}/${totalLines||lines.length}</text>
${inChorus?`<rect x="548" y="106" width="138" height="38" rx="19" fill="#ff7a18"/><text x="617" y="132" text-anchor="middle" font-family="FoxyMono" font-size="19" font-weight="bold" fill="#000000">CHORUS</text>`:''}
<text x="686" y="1178" text-anchor="end" font-family="FoxyMono" font-size="24" font-weight="bold" letter-spacing="4" fill="#ffb347" opacity="0.95">${esc(footerText)}</text>
${eq}
<rect x="0" y="1274" width="${W}" height="6" fill="#1c2b4a"/>
<rect x="0" y="1274" width="${(W*progress).toFixed(1)}" height="6" fill="#ff7a18"/>
</svg>`;
}

export async function renderCodeLyrics({ audioBuffer, title, artist, lines, start, seconds = CLIP_SECONDS, fps = FPS, fragmented = false, displayOffset = 0, totalSeconds = 0, lineOffset = 0, totalLines = 0, audioStart = null, pace = null, footer = 'FOXY TECH' }) {
  sweepTmp();
  const dir = tmpDir('foxy-codelyrics-');
  const audioIn = path.join(dir, 'in.audio'), out = path.join(dir, 'out.mp4');
  fs.writeFileSync(audioIn, audioBuffer);
  try {
    await new Promise((resolve, reject) => {
      // atrim = sample-accurate audio cut (input -ss on mp3 can drift).
      // Tight chunk timestamps (sync drift fix): AAC adds a 1024-sample
      // priming frame and rounds up to whole 1024-sample frames, so a 15s
      // chunk used to run 15.021s and overlap the next chunk; the stitch
      // remux resolved each overlap by shifting all later audio +~40ms,
      // accumulating ~0.7s of lyric drift by the end of a full song.
      // Feed the encoder exactly (whole AAC frames - priming) samples so
      // chunk audio ends just BEFORE the chunk boundary, never past it.
      const exactSamples = Math.max(1024, Math.floor(seconds * 48000 / 1024) * 1024 - 1024);
      const ff = spawn(ffmpegBin(), ['-y',
        // native 720x1280 frames (density 72 below): no half-size render +
        // bilinear upscale, that was the main blur. Timestamps unchanged.
        '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '720x1280', '-framerate', String(fps), '-i', 'pipe:0',
        '-i', audioIn,
        '-filter_complex', `[1:a]atrim=start=${audioStart ?? start}:end=${(audioStart ?? start) + seconds},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,dynaudnorm=f=150:g=15:p=0.95,alimiter=limit=0.95,apad,atrim=end_sample=${exactSamples}[a]`,
        '-map', '0:v', '-map', '[a]',
        // passthrough + avoid_negative_ts disabled: keep frame PTS exactly
        // N/fps (default sync stretched frame 0 to 147ms to chase AAC
        // priming, pushing every lyric frame +22ms within the chunk)
        // crf22 + 80k audio (2026-12-29 speed): ~12% smaller so parallel
        // chunks fit the stitch upload limit; look/sync unchanged.
        // -bf 0: B-frame reorder made fragmented MP4 video start_time=0.250
        // (every lyric frame 250ms late vs audio, foxy Snowman 2026-12-30)
        '-fps_mode', 'passthrough', '-avoid_negative_ts', 'disabled',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-bf', '0', '-crf', '22', '-maxrate', '1800k', '-bufsize', '3600k', '-g', '30', '-video_track_timescale', '1000', '-threads', BIG_RENDER ? '2' : '1',
        '-c:a', 'aac', '-b:a', '80k', '-ar', '48000', '-ac', '2', '-t', String(seconds), '-movflags', fragmented ? 'frag_keyframe+empty_moov+default_base_moof' : '+faststart', out,
      ], { stdio: ['pipe', 'ignore', 'pipe'] });
      let err = '';
      ff.stderr.on('data', d => { err = (err + d).slice(-2000); });
      ff.on('error', reject);
      ff.on('close', code => code === 0 ? resolve() : reject(new Error('ffmpeg failed: ' + err.slice(-300))));
      (async () => {
        const frames = Math.round(fps * seconds);
        const BATCH = BIG_RENDER ? 4 : 1; // Solare 5GiB frame pipeline; Render 512MB one at a time
        const frameCache = new Map();
        for (let b = 0; b < frames; b += BATCH) {
          const svgs = Array.from({length: Math.min(BATCH, frames-b)}, (_,k) =>
            frameSvg({ title, artist, lines, start, t: (b+k)/fps, clipSeconds: totalSeconds || seconds, displayOffset, lineOffset, totalLines, pace, footer }));
          const raws = await Promise.all(svgs.map(async svg => {
            if (frameCache.has(svg)) return frameCache.get(svg);
            const raw = await sharp(Buffer.from(svg), { density: 72 }).removeAlpha().raw().toBuffer();
            if (frameCache.size > (BIG_RENDER ? 32 : 4)) frameCache.delete(frameCache.keys().next().value);
            frameCache.set(svg, raw);
            return raw;
          }));
          for (const raw of raws) {
            if (!ff.stdin.write(raw)) await new Promise(r => ff.stdin.once('drain', r));
          }
        }
        ff.stdin.end();
      })().catch(e => { ff.kill(); reject(e); });
    });
    return fs.readFileSync(out);
  } finally {
    rmTmp(dir);
  }
}
