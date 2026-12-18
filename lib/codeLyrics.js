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


export async function fetchSyncedLyrics(query, audioDuration = 0, extraQuery = '', audioBuffer = null) {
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
        signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'FOXY BOT' },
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
      const res = await fetch(u, { signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'FOXY BOT' } });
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
  // Alignment lag is used ONLY to choose between same-duration entries,
  // never as a timing offset (2026-12-18 regression: foxy reported every
  // song out of sync). The flux-peak lag is beat-ambiguous — measured
  // +0.3..+0.4s on Snowman/Ordinary/Bad Habit whose raw LRC stamps were
  // already correct, so applying it typed every word ~0.3-0.5s after it
  // was sung (verified against transcribed vocal word times). Raw LRCLIB
  // stamps for the duration-matched entry are the sync reference; only
  // the silence-verified intro offset above may shift them.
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

// ---- frame rendering --------------------------------------------------------

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Scene computation shared by the SVG renderer (fallback/tests) and the
// canvas renderer (fast path): identical rows/camera/sync either way.
function buildScene({ title, artist, lines, start, t, clipSeconds = CLIP_SECONDS, displayOffset = 0, pace = null }) {
  const sungPace = pace || songPace(lines);
  const abs = start + t;
  const tq = Math.floor(t * 5) / 5; // cosmetic motion at 5fps: identical frames dedupe in the renderer, word sync stays exact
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

  // Vivid syntax on OLED black.
  const C = {
    kw: '#ff7edb', fn: '#00e5ff', var: '#addb67', str: '#ffd479',
    punct: '#89ddff', comment: '#546e7a',
  };
  const FONT = 36, CHAR = 21.6, ROW_H = 52, CODE_X = 64, BASE_Y = 196;

  // Big JavaScript statements. The lyric lives in a template literal so it
  // can wrap across rows while it is typed word-by-word in vocal sync.
  const openers = [
    [['  await ', C.kw], ['sing', C.fn], ['(', C.punct]],
    [['  return ', C.kw], ['(', C.punct]],
    i => [['  const ', C.kw], [`v${i + 1}`, C.var], [' = ', C.punct], ['(', C.punct]],
    [['  beat', C.var], ['.', C.punct], ['drop', C.fn], ['(', C.punct]],
    [['  lyrics', C.var], ['.', C.punct], ['push', C.fn], ['(', C.punct]],
    [['  console', C.var], ['.', C.punct], ['log', C.fn], ['(', C.punct]],
  ];
  const rows = [];
  const pushRow = (chunks, opts = {}) => rows.push({ chunks, ...opts });
  const trunc = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s;
  pushRow([['// ', C.comment], [trunc(`${title} — ${artist}`, 25), C.comment]], { fade: 0.28 });
  pushRow([['import ', C.kw], ['beat', C.var], [' from ', C.kw], ['"./song.js"', C.str], [';', C.punct]], { fade: 0.34 });
  pushRow([]);
  pushRow([['async function ', C.kw], ['sing', C.fn], ['() {', C.punct]], { fade: 0.45 });

  let activeFirstRow = -1, activeWordRow = -1, prevFocusRow = rows.length - 1;
  let cursor = null, ghostWord = '';
  const activeRowsIdx = [];

  lines.forEach((l, i) => {
    if (i > cur + 3) return; // next lines wait below as faint ghost code
    const words = wordTimings(l, nextOf(i), sungPace);
    const active = i === cur, done = i < cur, future = i > cur;
    const typed = words.map(wd => {
      if (future) return { ...wd, shown: wd.w, state: 'future' };
      if (done || abs >= wd.end) return { ...wd, shown: wd.w, state: 'done' };
      if (abs <= wd.start) return { ...wd, shown: '', state: 'todo' };
      // Word fully typed by ~55% of its slot: a word is recognised when
      // it STARTS being sung, not when it ends. Typing across the whole
      // slot made every word land late.
      const frac = (abs - wd.start) / Math.max(0.05, (wd.end - wd.start) * 0.55);
      return { ...wd, shown: wd.w.slice(0, Math.max(1, Math.ceil(wd.w.length * frac))), state: 'now' };
    });
    const allTyped = typed.every(wd => wd.state === 'done');
    const dist = cur - i;
    // Background code stays far below the sung lyric: upcoming lines are
    // barely-there previews, sung lines recede fast once passed.
    const fade = active ? 1 : future ? [0.07, 0.045, 0.028][i - cur - 1] ?? 0.028 : dist === 1 ? 0.30 : dist === 2 ? 0.17 : 0.09;
    if (active) { prevFocusRow = rows.length - 1; activeFirstRow = rows.length; }

    const opener = l.chorus
      ? [['  await ', C.kw], ['chorus', '#ff7a18'], ['.', C.punct], ['sing', C.fn], ['(', C.punct]]
      : typeof openers[i % openers.length] === 'function'
        ? openers[i % openers.length](i) : openers[i % openers.length];
    pushRow(opener, { active, lyric: i, fade });
    if (active) activeRowsIdx.push(rows.length - 1);

    // Wrap lyric words at 24 chars: big type, screen-filling.
    const wrapped = [];
    let rowWords = [], len = 0;
    for (const wd of typed) {
      if (len + wd.w.length + 1 > 24 && rowWords.length) { wrapped.push(rowWords); rowWords = []; len = 0; }
      rowWords.push(wd); len += wd.w.length + 1;
    }
    if (rowWords.length) wrapped.push(rowWords);

    wrapped.forEach((rw, ri) => {
      const started = rw.some(wd => wd.state !== 'todo');
      if (active && !started && ri > 0) return; // row not reached yet
      const chunks = [['    ', C.punct]];
      if (ri === 0) chunks.push(['`', C.str]);
      rw.forEach((wd, wi) => {
        const wi2 = typed.indexOf(wd);
        const isLastStarted = active && wd.state !== 'todo' &&
          !typed.slice(wi2 + 1).some(x => x.state !== 'todo');
        chunks.push([(wd.shown || '') + (wi < rw.length - 1 ? ' ' : ''), wd.state === 'now' ? '#ffffff' : (l.chorus ? '#ffb347' : C.str), wd.state === 'now']);
        if (active && isLastStarted) {
          activeWordRow = rows.length;
          // Autocomplete ghost text: the rest of this word + the next word,
          // faint, exactly like an editor suggesting ahead of the cursor.
          const rest = wd.state === 'now' ? wd.w.slice(wd.shown.length) : '';
          const nextWord = typed[wi2 + 1]?.w || '';
          ghostWord = nextWord;
          const used = chunks.reduce((a, c) => a + c[0].length, 0);
          const ghost = (rest + (nextWord ? ' ' + nextWord : '')).slice(0, Math.max(0, 29 - used));
          if (ghost.trim()) chunks.push([ghost, '#39424f', false, true]);
          cursor = { row: rows.length, chars: used };
        }
      });
      if (ri === wrapped.length - 1 && (done || allTyped || future)) chunks.push(['`', C.str]);
      pushRow(chunks, { active, lyric: i, fade });
      if (active) activeRowsIdx.push(rows.length - 1);
    });

    if (done || allTyped || future) {
      pushRow([['  );', C.punct]], { active, lyric: i, fade });
      if (active) activeRowsIdx.push(rows.length - 1);
    }
  });
  if (cur >= lines.length - 1 && lines.length) pushRow([['}', C.punct]], { fade: 0.3 });
  if (activeWordRow < 0) activeWordRow = Math.max(0, activeFirstRow);

  // ---- camera: snap/whip on each new line, zoom-out settle, float drift,
  // tilting the whole code block like a handheld shot of a monitor.
  const curLine = cur >= 0 ? lines[cur] : null;
  const lineAge = curLine ? Math.max(0, abs - curLine.time) : t;
  const lineAgeQ = Math.floor(lineAge * 5) / 5;
  const dir = cur % 2 === 0 ? 1 : -1;
  const whipF = easeOutBack(lineAgeQ / 0.45);
  const angle = lerp(-dir * 1.15, dir * 1.15, whipF) + Math.sin(tq * 0.9) * 0.28;
  const inChorus = !!curLine?.chorus;
  const scale = (curLine ? (inChorus ? 1.07 : 1.025) + (inChorus ? 0.19 : 0.135) * Math.exp(-lineAgeQ * 3.1) : 1.16 - 0.13 * easeOut(tq / 1.2))
    + Math.sin(tq * 1.7) * 0.007;
  const whipX = Math.sin(clamp(lineAgeQ / 0.45, 0, 1) * Math.PI) * dir * 20 * Math.exp(-lineAgeQ * 2.2);
  const floatX = Math.sin(tq * 1.15) * 7, floatY = Math.sin(tq * 1.35 + 1) * 8;
  // Smooth scroll: ease from the previous line's focus to the current word.
  const focusY = 648;
  const scrollTarget = curLine ? focusY - (BASE_Y + activeWordRow * ROW_H) : 40;
  const scrollPrev = curLine ? focusY - (BASE_Y + prevFocusRow * ROW_H) : 40;
  const scroll = lerp(scrollPrev, scrollTarget, easeInOut(lineAgeQ / 0.55));
  const cam = `translate(${(360 + whipX + floatX).toFixed(1)} ${(660 + floatY).toFixed(1)}) scale(${scale.toFixed(4)}) rotate(${angle.toFixed(3)}) skewY(${(angle * 0.32).toFixed(3)}) translate(-360 -660) translate(0 ${scroll.toFixed(1)})`;
  return { rows, cur, curLine, inChorus, scroll, cam, activeRowsIdx, cursor, ghostWord,
    lineAgeQ, t, tq, progress, mm, ss, C, FONT, CHAR, ROW_H, CODE_X, BASE_Y, trunc, clamp,
    whipX, floatX, floatY, scale, angle };
}

export function frameSvg({ title, artist, lines, start, t, clipSeconds = CLIP_SECONDS, displayOffset = 0, lineOffset = 0, totalLines = 0, pace = null }) {
  const { rows, cur, curLine, inChorus, scroll, cam, activeRowsIdx, cursor, ghostWord,
    lineAgeQ, tq, progress, mm, ss, C, FONT, CHAR, ROW_H, CODE_X, BASE_Y, trunc, clamp } =
    buildScene({ title, artist, lines, start, t, clipSeconds, displayOffset, pace });

  const rowY = idx => BASE_Y + idx * ROW_H;
  const renderRow = (r, idx, override = null, dx = 0, dy = 0, op = null) => {
    const y = rowY(idx) + dy;
    if (y + scroll < 30 || y + scroll > 1250) return '';
    let x = CODE_X + dx;
    let hl = '', squiggle = '';
    const tspans = r.chunks.map(([txt, c, isNow, isGhost]) => {
      const fill = override || c;
      const style = isGhost ? ' font-style="italic" opacity="0.16"' : isNow ? ' font-weight="bold"' : '';
      const s = `<tspan fill="${fill}"${style}>${esc(txt)}</tspan>`;
      if (isNow && !override) {
        const w = Math.max(CHAR, txt.trim().length * CHAR);
        hl = `<rect x="${x - 4}" y="${y - 34}" width="${w + 10}" height="46" rx="8" fill="#ff7a18" opacity="0.92"/>`;
        // Error squiggle under the word being sung, like a spellchecker.
        const pts = [];
        for (let px = 0; px <= w; px += 8) pts.push(`${(x + px).toFixed(1)},${(y + 13 + ((px / 8) % 2 ? -3.5 : 3.5)).toFixed(1)}`);
        squiggle = `<polyline points="${pts.join(' ')}" fill="none" stroke="#ff3860" stroke-width="3.2" stroke-linecap="round"/>`;
      }
      x += txt.length * CHAR;
      return s;
    }).join('');
    const opacity = op ?? r.fade ?? 1;
    return `${hl}<text x="${CODE_X + dx}" y="${y}" font-family="FoxyMono" font-size="${FONT}" xml:space="preserve" opacity="${opacity}">${tspans}</text>${squiggle}`;
  };

  const code = rows.map((r, idx) => renderRow(r, idx)).join('\n');

  // Glitch: RGB-split copies of the active statement + slice bars, only in
  // the first moments of a new line (the camera snap).
  let glitch = '';
  if (curLine && lineAgeQ < 0.26) {
    const gi = 1 - lineAgeQ / 0.26;
    const copies = activeRowsIdx.map(idx =>
      renderRow(rows[idx], idx, '#00e5ff', -5 * gi, 0, 0.4 * gi) +
      renderRow(rows[idx], idx, '#ff2e88', 5 * gi, 2, 0.4 * gi)).join('');
    const bars = Array.from({ length: 6 }, (_, k) => {
      const by = 180 + ((cur * 173 + k * 211 + Math.floor(tq * 24) * 37) % 900);
      const bw = 60 + ((k * 149 + cur * 61) % 220);
      return `<rect x="${(k * 173 + cur * 71) % 520}" y="${by - scroll}" width="${bw}" height="${2 + (k % 2) * 2}" fill="${k % 2 ? '#00e5ff' : '#ff2e88'}" opacity="${(0.28 * gi).toFixed(3)}"/>`;
    }).join('');
    glitch = copies + bars;
  }

  // Active statement glow + accent bar.
  let glow = '';
  if (activeRowsIdx.length) {
    const y1 = rowY(activeRowsIdx[0]) - 44, y2 = rowY(activeRowsIdx[activeRowsIdx.length - 1]) + 22;
    const pulse = 0.10 + 0.16 * Math.exp(-lineAgeQ * 3.5);
    glow = `<rect x="26" y="${y1}" width="668" height="${y2 - y1}" rx="18" fill="${inChorus ? '#ff7a18' : '#7c4dff'}" opacity="${(inChorus ? pulse * 1.5 : pulse).toFixed(3)}"/>
<rect x="26" y="${y1}" width="6" height="${y2 - y1}" rx="3" fill="#ff7a18"/>`;
  }

  // Cursor + autocomplete popup suggesting the next word.
  let cursorSvg = '', popup = '';
  if (cursor && Math.floor(t * 2.4) % 2 === 0) {
    const cx = CODE_X + cursor.chars * CHAR, cy = rowY(cursor.row);
    cursorSvg = `<rect x="${(cx + 3).toFixed(1)}" y="${cy - 32}" width="5" height="42" fill="#ffffff"/>`;
  }
  if (cursor && ghostWord) {
    const cx = CODE_X + cursor.chars * CHAR, cy = rowY(cursor.row);
    const pw = 110 + ghostWord.length * 13;
    const px = clamp(cx, 40, 720 - pw - 24), py = cy + 30;
    popup = `<g opacity="0.42"><rect x="${px.toFixed(1)}" y="${py}" width="${pw}" height="52" rx="12" fill="#0b1020" stroke="#1d5f73" stroke-width="1.6"/>
<text x="${(px + 16).toFixed(1)}" y="${py + 35}" font-family="FoxyMono" font-size="23" fill="#2e7d99">✦ ${esc(ghostWord)}</text>
<rect x="${(px + pw - 62).toFixed(1)}" y="${py + 11}" width="48" height="30" rx="7" fill="#14213c"/>
<text x="${(px + pw - 38).toFixed(1)}" y="${py + 32}" text-anchor="middle" font-family="FoxyMono" font-size="17" fill="#5d7d43">Tab</text></g>`;
  }

  const eq = Array.from({ length: 18 }, (_, k) => {
    const h = 8 + Math.abs(Math.sin(tq * 6 + k * 1.35)) * (10 + 22 * Math.exp(-lineAgeQ * 2.5));
    return `<rect x="${486 + k * 11}" y="${(1238 - h).toFixed(1)}" width="6" height="${h.toFixed(1)}" rx="3" fill="${k % 3 ? '#00e5ff' : '#ff7a18'}" opacity="0.9"/>`;
  }).join('');

  return `<svg xml:space="preserve" width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
<defs>
<radialGradient id="glowA" cx="18%" cy="8%" r="65%"><stop offset="0%" stop-color="#123a5c" stop-opacity="0.85"/><stop offset="100%" stop-color="#000000" stop-opacity="0"/></radialGradient>
<radialGradient id="glowB" cx="92%" cy="88%" r="60%"><stop offset="0%" stop-color="#3b1454" stop-opacity="0.8"/><stop offset="100%" stop-color="#000000" stop-opacity="0"/></radialGradient>
</defs>
<rect width="${W}" height="${H}" fill="#000000"/>
<rect width="${W}" height="${H}" fill="url(#glowA)"/>
<rect width="${W}" height="${H}" fill="url(#glowB)"/>
<text x="560" y="430" font-family="FoxyMono" font-size="330" font-weight="bold" fill="#ffffff" opacity="0.045" transform="rotate(8 560 430)">{ }</text>
<text x="-30" y="1120" font-family="FoxyMono" font-size="240" font-weight="bold" fill="#00e5ff" opacity="0.04" transform="rotate(-10 0 1120)">&lt;/&gt;</text>
<g transform="${cam}">
${glow}
${glitch}
${code}
${cursorSvg}
${popup}
</g>
<!-- minimal chrome: one fox at the top -->
<rect width="${W}" height="84" fill="#000000" opacity="0.94"/>
<circle cx="52" cy="42" r="27" fill="#ff7a18"/>
<polygon points="38,28 46,44 30,42" fill="#fff"/><polygon points="66,28 58,44 74,42" fill="#fff"/><polygon points="34,40 70,40 52,66" fill="#ffffff"/><circle cx="44" cy="47" r="3" fill="#111"/><circle cx="60" cy="47" r="3" fill="#111"/><polygon points="48,58 56,58 52,64" fill="#111"/>
<text x="92" y="55" font-family="FoxyMono" font-size="30" font-weight="bold" fill="#ffffff">lyrics.js</text>
<text x="686" y="54" text-anchor="end" font-family="FoxyMono" font-size="20" fill="#8b9bb4">${esc(trunc(`${title} — ${artist}`, 30))}</text>
<rect x="0" y="84" width="${W}" height="2" fill="#1c2b4a"/>
<!-- bottom strip -->
<rect x="0" y="1196" width="${W}" height="84" fill="#000000" opacity="0.94"/>
<text x="34" y="1246" font-family="FoxyMono" font-size="21" fill="#8b9bb4">${mm}:${ss} · line ${Math.max(1, cur + 1 + lineOffset)}/${totalLines || lines.length}</text>
${inChorus ? `<rect x="548" y="104" width="138" height="38" rx="19" fill="#ff7a18"/><text x="617" y="130" text-anchor="middle" font-family="FoxyMono" font-size="19" font-weight="bold" fill="#000000">CHORUS</text>` : ''}
<text x="686" y="1178" text-anchor="end" font-family="FoxyMono" font-size="17" letter-spacing="3" fill="#ffffff" opacity="0.38">FOXY TECH</text>
${eq}
<rect x="0" y="1274" width="${W}" height="6" fill="#1c2b4a"/>
<rect x="0" y="1274" width="${(W * progress).toFixed(1)}" height="6" fill="#ff7a18"/>
</svg>`;
}

// ---- canvas frame renderer (fast path) -----------------------------------
// Same scene as frameSvg, drawn with Skia canvas at 360x640 (half scale,
// ffmpeg upscales to 720x1280 exactly as the sharp path did). Rasterizing
// SVG text with sharp/librsvg was the chunk bottleneck (~3.5s of a 4.6s
// local chunk, far worse on Vercel); canvas draws a frame in ~3ms.
let canvasMod = null, canvasTried = false;
async function loadCanvas() {
  // Canvas fast path DISABLED by default (2026-12-18): foxy reported every
  // song out of sync after it shipped, even though synthetic A/V timing
  // measured identical to sharp. Sync > speed: sharp is the live path
  // until canvas is re-proven in foxy's hands. Opt in: VIDEEO_CANVAS=1.
  if (process.env.VIDEEO_CANVAS !== '1') return null;
  if (canvasTried) return canvasMod;
  canvasTried = true;
  try {
    canvasMod = await import('@napi-rs/canvas');
    const fd = path.join(os.tmpdir(), 'foxy-fonts');
    canvasMod.GlobalFonts.registerFromPath(path.join(fd, 'FoxyMono.ttf'), 'FoxyMono');
    canvasMod.GlobalFonts.registerFromPath(path.join(fd, 'FoxyMono-Bold.ttf'), 'FoxyMono');
  } catch { canvasMod = null; }
  return canvasMod;
}

function drawFrame(ctx, args) {
  const { title, artist, lines, lineOffset = 0, totalLines = 0 } = args;
  const sc = buildScene(args);
  const { rows, cur, curLine, inChorus, scroll, activeRowsIdx, cursor, ghostWord,
    lineAgeQ, t, tq, progress, mm, ss, FONT, CHAR, ROW_H, CODE_X, BASE_Y, trunc, clamp,
    whipX, floatX, floatY, scale, angle } = sc;
  ctx.save();
  ctx.scale(0.5, 0.5); // draw in 720x1280 scene coordinates
  // background
  ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, W, H);
  let g = ctx.createRadialGradient(0.18 * W, 0.08 * H, 0, 0.18 * W, 0.08 * H, 0.65 * Math.max(W, H));
  g.addColorStop(0, 'rgba(18,58,92,0.85)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  g = ctx.createRadialGradient(0.92 * W, 0.88 * H, 0, 0.92 * W, 0.88 * H, 0.60 * Math.max(W, H));
  g.addColorStop(0, 'rgba(59,20,84,0.8)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.font = 'bold 330px FoxyMono'; ctx.fillStyle = '#ffffff'; ctx.globalAlpha = 0.045;
  ctx.save(); ctx.translate(560, 430); ctx.rotate(8 * Math.PI / 180); ctx.fillText('{ }', 0, 0); ctx.restore();
  ctx.font = 'bold 240px FoxyMono'; ctx.fillStyle = '#00e5ff'; ctx.globalAlpha = 0.04;
  ctx.save(); ctx.translate(-30, 1120); ctx.rotate(-10 * Math.PI / 180); ctx.fillText('</>', 0, 0); ctx.restore();
  ctx.globalAlpha = 1;

  const rowY = idx => BASE_Y + idx * ROW_H;
  const drawRow = (r, idx, override = null, dx = 0, dy = 0, op = null) => {
    const y = rowY(idx) + dy;
    if (y + scroll < 30 || y + scroll > 1250) return;
    const opacity = op ?? r.fade ?? 1;
    let x = CODE_X + dx;
    for (const [txt, c, isNow, isGhost] of r.chunks) {
      if (isNow && !override) {
        const w = Math.max(CHAR, txt.trim().length * CHAR);
        ctx.globalAlpha = 0.92; ctx.fillStyle = '#ff7a18';
        ctx.beginPath(); ctx.roundRect(x - 4, y - 34, w + 10, 46, 8); ctx.fill();
        ctx.globalAlpha = 1; ctx.strokeStyle = '#ff3860'; ctx.lineWidth = 3.2;
        ctx.lineCap = 'round'; ctx.beginPath();
        for (let px = 0; px <= w; px += 8) {
          const py = y + 13 + ((px / 8) % 2 ? -3.5 : 3.5);
          if (px === 0) ctx.moveTo(x + px, py); else ctx.lineTo(x + px, py);
        }
        ctx.stroke();
      }
      ctx.font = `${isGhost ? 'italic ' : isNow ? 'bold ' : ''}${FONT}px FoxyMono`;
      ctx.fillStyle = override || c;
      ctx.globalAlpha = opacity * (isGhost ? 0.16 : 1);
      if (txt) ctx.fillText(txt, x, y);
      x += txt.length * CHAR;
    }
    ctx.globalAlpha = 1;
  };

  // camera
  ctx.save();
  ctx.translate(360 + whipX + floatX, 660 + floatY);
  ctx.scale(scale, scale);
  ctx.rotate(angle * Math.PI / 180);
  ctx.transform(1, Math.tan(angle * 0.32 * Math.PI / 180), 0, 1, 0, 0);
  ctx.translate(-360, -660);
  ctx.translate(0, scroll);

  if (activeRowsIdx.length) {
    const y1 = rowY(activeRowsIdx[0]) - 44, y2 = rowY(activeRowsIdx[activeRowsIdx.length - 1]) + 22;
    const pulse = 0.10 + 0.16 * Math.exp(-lineAgeQ * 3.5);
    ctx.globalAlpha = inChorus ? pulse * 1.5 : pulse;
    ctx.fillStyle = inChorus ? '#ff7a18' : '#7c4dff';
    ctx.beginPath(); ctx.roundRect(26, y1, 668, y2 - y1, 18); ctx.fill();
    ctx.globalAlpha = 1; ctx.fillStyle = '#ff7a18';
    ctx.beginPath(); ctx.roundRect(26, y1, 6, y2 - y1, 3); ctx.fill();
  }
  if (curLine && lineAgeQ < 0.26) {
    const gi = 1 - lineAgeQ / 0.26;
    for (const idx of activeRowsIdx) {
      drawRow(rows[idx], idx, '#00e5ff', -5 * gi, 0, 0.4 * gi);
      drawRow(rows[idx], idx, '#ff2e88', 5 * gi, 2, 0.4 * gi);
    }
    for (let k = 0; k < 6; k++) {
      const by = 180 + ((cur * 173 + k * 211 + Math.floor(tq * 24) * 37) % 900);
      const bw = 60 + ((k * 149 + cur * 61) % 220);
      ctx.globalAlpha = 0.28 * gi; ctx.fillStyle = k % 2 ? '#00e5ff' : '#ff2e88';
      ctx.fillRect((k * 173 + cur * 71) % 520, by - scroll, bw, 2 + (k % 2) * 2);
    }
    ctx.globalAlpha = 1;
  }
  rows.forEach((r, idx) => drawRow(r, idx));
  if (cursor && Math.floor(t * 2.4) % 2 === 0) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(CODE_X + cursor.chars * CHAR + 3, rowY(cursor.row) - 32, 5, 42);
  }
  if (cursor && ghostWord) {
    const cx = CODE_X + cursor.chars * CHAR;
    const pw = 110 + ghostWord.length * 13;
    const px = clamp(cx, 40, 720 - pw - 24), py = rowY(cursor.row) + 30;
    ctx.globalAlpha = 0.42;
    ctx.fillStyle = '#0b1020'; ctx.strokeStyle = '#1d5f73'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.roundRect(px, py, pw, 52, 12); ctx.fill(); ctx.stroke();
    ctx.font = '23px FoxyMono'; ctx.fillStyle = '#2e7d99';
    ctx.fillText(`✦ ${ghostWord}`, px + 16, py + 35);
    ctx.fillStyle = '#14213c';
    ctx.beginPath(); ctx.roundRect(px + pw - 62, py + 11, 48, 30, 7); ctx.fill();
    ctx.font = '17px FoxyMono'; ctx.fillStyle = '#5d7d43'; ctx.textAlign = 'center';
    ctx.fillText('Tab', px + pw - 38, py + 32); ctx.textAlign = 'left';
    ctx.globalAlpha = 1;
  }
  ctx.restore(); // camera

  // minimal chrome: one fox at the top
  ctx.globalAlpha = 0.94; ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, W, 84); ctx.globalAlpha = 1;
  ctx.fillStyle = '#ff7a18'; ctx.beginPath(); ctx.arc(52, 42, 27, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#ffffff';
  const poly = pts => { ctx.beginPath(); pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.closePath(); ctx.fill(); };
  poly([[38, 28], [46, 44], [30, 42]]); poly([[66, 28], [58, 44], [74, 42]]); poly([[34, 40], [70, 40], [52, 66]]);
  ctx.fillStyle = '#111111';
  ctx.beginPath(); ctx.arc(44, 47, 3, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(60, 47, 3, 0, Math.PI * 2); ctx.fill();
  poly([[48, 58], [56, 58], [52, 64]]);
  ctx.font = 'bold 30px FoxyMono'; ctx.fillStyle = '#ffffff'; ctx.fillText('lyrics.js', 92, 55);
  ctx.font = '20px FoxyMono'; ctx.fillStyle = '#8b9bb4'; ctx.textAlign = 'right';
  ctx.fillText(trunc(`${title} — ${artist}`, 30), 686, 54); ctx.textAlign = 'left';
  ctx.fillStyle = '#1c2b4a'; ctx.fillRect(0, 84, W, 2);
  ctx.globalAlpha = 0.94; ctx.fillStyle = '#000000'; ctx.fillRect(0, 1196, W, 84); ctx.globalAlpha = 1;
  ctx.font = '21px FoxyMono'; ctx.fillStyle = '#8b9bb4';
  ctx.fillText(`${mm}:${ss} · line ${Math.max(1, cur + 1 + lineOffset)}/${totalLines || lines.length}`, 34, 1246);
  if (inChorus) {
    ctx.fillStyle = '#ff7a18';
    ctx.beginPath(); ctx.roundRect(548, 104, 138, 38, 19); ctx.fill();
    ctx.font = 'bold 19px FoxyMono'; ctx.fillStyle = '#000000'; ctx.textAlign = 'center';
    ctx.fillText('CHORUS', 617, 130); ctx.textAlign = 'left';
  }
  ctx.font = '17px FoxyMono'; ctx.fillStyle = '#ffffff'; ctx.globalAlpha = 0.38;
  ctx.textAlign = 'right'; try { ctx.letterSpacing = '3px'; } catch {}
  ctx.fillText('FOXY TECH', 686, 1178);
  try { ctx.letterSpacing = '0px'; } catch {}
  ctx.textAlign = 'left'; ctx.globalAlpha = 1;
  for (let k = 0; k < 18; k++) {
    const h = 8 + Math.abs(Math.sin(tq * 6 + k * 1.35)) * (10 + 22 * Math.exp(-lineAgeQ * 2.5));
    ctx.globalAlpha = 0.9; ctx.fillStyle = k % 3 ? '#00e5ff' : '#ff7a18';
    ctx.fillRect(486 + k * 11, 1238 - h, 6, h);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#1c2b4a'; ctx.fillRect(0, 1274, W, 6);
  ctx.fillStyle = '#ff7a18'; ctx.fillRect(0, 1274, W * progress, 6);
  ctx.restore();
}

export async function renderCodeLyrics({ audioBuffer, title, artist, lines, start, seconds = CLIP_SECONDS, fps = FPS, fragmented = false, displayOffset = 0, totalSeconds = 0, lineOffset = 0, totalLines = 0, audioStart = null, pace = null }) {
  sweepTmp();
  const canvas = await loadCanvas();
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
        '-f', 'rawvideo', '-pix_fmt', canvas ? 'rgba' : 'rgb24', '-s', '360x640', '-framerate', String(fps), '-i', 'pipe:0',
        '-i', audioIn,
        '-filter_complex', `[0:v]scale=720:1280:flags=bilinear[v];[1:a]atrim=start=${audioStart ?? start}:end=${(audioStart ?? start) + seconds},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,dynaudnorm=f=150:g=15:p=0.95,alimiter=limit=0.95,apad,atrim=end_sample=${exactSamples}[a]`,
        '-map', '[v]', '-map', '[a]',
        // passthrough + avoid_negative_ts disabled: keep frame PTS exactly
        // N/fps (default sync stretched frame 0 to 147ms to chase AAC
        // priming, pushing every lyric frame +22ms within the chunk)
        '-fps_mode', 'passthrough', '-avoid_negative_ts', 'disabled',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-crf', '28', '-maxrate', '450k', '-bufsize', '900k', '-g', '30', '-video_track_timescale', '1000', '-threads', '0',
        '-c:a', 'aac', '-b:a', '96k', '-ar', '48000', '-ac', '2', '-t', String(seconds), '-movflags', fragmented ? 'frag_keyframe+empty_moov+default_base_moof' : '+faststart', out,
      ], { stdio: ['pipe', 'ignore', 'pipe'] });
      let err = '';
      ff.stderr.on('data', d => { err = (err + d).slice(-2000); });
      ff.on('error', reject);
      ff.on('close', code => code === 0 ? resolve() : reject(new Error('ffmpeg failed: ' + err.slice(-300))));
      (async () => {
        const frames = Math.round(fps * seconds);
        const frameArgs = f => ({ title, artist, lines, start, t: f / fps, clipSeconds: totalSeconds || seconds, displayOffset, lineOffset, totalLines, pace });
        if (canvas) {
          const cv = canvas.createCanvas(360, 640);
          const ctx = cv.getContext('2d');
          for (let f = 0; f < frames; f++) {
            drawFrame(ctx, frameArgs(f));
            if (!ff.stdin.write(cv.data())) await new Promise(r => ff.stdin.once('drain', r));
          }
        } else {
          const BATCH = 6; // render frames in parallel, write in order
          const frameCache = new Map();
          for (let b = 0; b < frames; b += BATCH) {
            const svgs = Array.from({length: Math.min(BATCH, frames-b)}, (_,k) => frameSvg(frameArgs(b+k)));
            const raws = await Promise.all(svgs.map(async svg => {
              if (frameCache.has(svg)) return frameCache.get(svg);
              const raw = await sharp(Buffer.from(svg), { density: 36 }).removeAlpha().raw().toBuffer();
              if (frameCache.size > 24) frameCache.delete(frameCache.keys().next().value);
              frameCache.set(svg, raw);
              return raw;
            }));
            for (const raw of raws) {
              if (!ff.stdin.write(raw)) await new Promise(r => ff.stdin.once('drain', r));
            }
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
