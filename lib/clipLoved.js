// Clip timing ONLY (foxy, 2026-12-28): a Clip is NOT a fixed 30s.
// It is the part people replay most (YouTube Most Replayed heatmap),
// completed to the end of its musical section (chorus + post-chorus
// refrain — never cut where the heat drops mid-section), with 3s
// before the loved part and 5s after it. No heatmap / no confident
// section -> null, and prepare() falls back to the previous picker.
// This module never touches lyric sync, entry selection or rendering.
import yts from 'yt-search';

const PAD_BEFORE = 3;   // seconds before the loved part (foxy)
const PAD_AFTER = 5;    // seconds after the loved part (foxy)
const MAX_LOVED = 65;   // a loved section longer than this is not a clip

const norm = t => String(t || '')
  .replace(/\([^)]*\)/g, ' ')            // drop "(out)" style echoes
  .toLowerCase().replace(/[^a-z0-9 ]/g, ' ')
  .replace(/\s+/g, ' ').trim();

// Most Replayed markers ride in the public watch page's ytInitialData
// (frameworkUpdates -> macroMarkersListEntity, MARKER_TYPE_HEATMAP).
// No API key, no extra dependency. Any failure -> null -> fallback.
export async function fetchHeatMarkers(videoId) {
  if (!/^[\w-]{11}$/.test(videoId || '')) return null;
  try {
    const r = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
      headers: { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'en-US' },
      signal: AbortSignal.timeout(9000),
    });
    if (!r.ok) return null;
    const html = await r.text();
    const at = html.indexOf('var ytInitialData = ');
    if (at < 0) return null;
    const jsonStart = at + 'var ytInitialData = '.length;
    const end = html.indexOf(';</script>', jsonStart);
    if (end < 0) return null;
    const data = JSON.parse(html.slice(jsonStart, end));
    const mutations = data?.frameworkUpdates?.entityBatchUpdate?.mutations || [];
    for (const m of mutations) {
      const list = m?.payload?.macroMarkersListEntity?.markersList;
      if (list?.markerType !== 'MARKER_TYPE_HEATMAP' || !list.markers?.length) continue;
      return list.markers
        .map(x => ({
          start: (+x.startMillis || 0) / 1000,
          span: (+x.durationMillis || 0) / 1000,
          value: +x.intensityScoreNormalized || 0,
        }))
        .filter(x => x.span > 0)
        .sort((a, b) => a.start - b.start);
    }
    return null;
  } catch { return null; }
}

// When the audio did not come from a known video (upload / pasted
// link), find same-recording candidates by title+artist and take the
// first whose length matches the actual audio (heat timing only
// transfers between identical-length recordings).
async function heatForSong({ title, artist, duration, videoId }) {
  if (videoId) {
    const heat = await fetchHeatMarkers(videoId);
    if (heat?.length) return heat;
  }
  try {
    const res = await yts(`${title} ${artist} official audio`);
    const bad = /live|cover|remix|karaoke|sped|slowed|instrumental|reaction|tutorial/i;
    const cands = (res.videos || []).slice(0, 12)
      .filter(v => v.seconds && Math.abs(v.seconds - duration) <= 4 && !bad.test(v.title || ''))
      .sort((a, b) => (b.views || 0) - (a.views || 0));
    for (const c of cands.slice(0, 4)) {
      const heat = await fetchHeatMarkers(c.videoId);
      if (heat?.length) return heat;
    }
  } catch {}
  return null;
}

// Sung end of a line: the next line usually starts right after, but
// a long instrumental gap after a held last word ("Baby") must not
// stretch the section to the next verse.
function lineEnd(lines, i, duration) {
  const next = lines[i + 1]?.time ?? duration;
  const words = String(lines[i].text || '').split(/\s+/).filter(Boolean).length;
  const sung = Math.max(1.5, Math.min(5.5, 1.0 + words * 0.42));
  return Math.min(duration, next, lines[i].time + sung);
}

// Post-chorus refrain: lines after the chorus block that also follow
// the OTHER chorus occurrence at the same offset (Snowman's "My
// snowman and me / Baby", Ordinary's "out of the ordinary" tail).
// That is the section completing itself; the first line that does
// not repeat there is the next verse/bridge, so we stop before it.
function sectionEndLine(lines, ranges, range) {
  const blockEnd = range.startLine + range.lines - 1;
  let end = blockEnd;
  for (let j = blockEnd + 1; j < lines.length; j++) {
    const offset = j - blockEnd - 1;
    const repeats = ranges.some(r2 => {
      if (r2 === range) return false;
      const k = r2.startLine + r2.lines + offset;
      return k < lines.length && norm(lines[k].text) === norm(lines[j].text);
    });
    if (!repeats) break;
    end = j;
  }
  return end;
}

export function lovedWindow({ lines, duration, chorusRanges, markers }) {
  const ls = [...(lines || [])].filter(l => l && isFinite(l.time)).sort((a, b) => a.time - b.time);
  if (!ls.length || !duration || !markers?.length) return null;
  const intensityAt = sec => {
    let best = 0;
    for (const m of markers)
      if (sec >= m.start && sec < m.start + m.span) best = Math.max(best, m.value);
    return best;
  };
  // Replay peak, ignoring the intro artifact at 0s and the outro.
  let peak = { at: 0, value: 0 };
  for (const m of markers)
    if (m.start >= 8 && m.start < duration - 5 && m.value > peak.value)
      peak = { at: m.start + m.span / 2, value: m.value };
  if (peak.value < 0.35) return null; // no real loved part -> fallback

  const scoreSection = (start, end) => {
    let sum = 0, top = 0, n = 0;
    for (let s = start; s < end; s += 1) {
      const v = intensityAt(s); sum += v; top = Math.max(top, v); n++;
    }
    return n ? sum / n + 0.5 * top : 0;
  };
  const finish = (lovedStart, lovedEnd, reason, score) => ({
    start: +Math.max(0, lovedStart - PAD_BEFORE).toFixed(2),
    seconds: +(Math.min(duration, lovedEnd + PAD_AFTER) - Math.max(0, lovedStart - PAD_BEFORE)).toFixed(2),
    lovedStart: +lovedStart.toFixed(2),
    lovedEnd: +lovedEnd.toFixed(2),
    reason, score,
  });

  // Candidate sections: each chorus occurrence, completed through
  // its post-chorus refrain. If the completed section is clip-sized
  // it always wins over the bare chorus block for that occurrence —
  // ending at the block is exactly the mid-section cut foxy rejected.
  const candidates = [];
  for (const range of chorusRanges || []) {
    const start = ls[range.startLine]?.time;
    if (start == null) continue;
    const blockEnd = range.startLine + range.lines - 1;
    const fullEnd = sectionEndLine(ls, chorusRanges, range);
    let end = lineEnd(ls, fullEnd, duration);
    if (end - start > MAX_LOVED) end = lineEnd(ls, blockEnd, duration);
    if (end - start < 8 || end - start > MAX_LOVED) continue;
    candidates.push(finish(start, end, 'most replayed', scoreSection(start, end)));
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0] || null;

  // If the replay peak sits far outside the best chorus section and
  // is much hotter, the loved part is somewhere else (a bridge, a
  // verse people loop): build the section around the peak instead,
  // ending at the next structural boundary (chorus/post end or a
  // line before a long instrumental gap).
  const peakOutside = !best || peak.at < best.lovedStart - 5 || peak.at > best.lovedEnd + 5;
  if (peakOutside && (!best || peak.value > intensityAt(best.lovedStart) + 0.2 || !best)) {
    const startIdx = Math.max(0, ls.findLastIndex(l => l.time <= peak.at));
    const start = ls[startIdx].time;
    const boundaries = [];
    for (const range of chorusRanges || []) {
      boundaries.push(lineEnd(ls, range.startLine + range.lines - 1, duration));
      boundaries.push(lineEnd(ls, sectionEndLine(ls, chorusRanges, range), duration));
    }
    for (let i = startIdx; i + 1 < ls.length; i++)
      if (ls[i + 1].time - ls[i].time > 5) boundaries.push(lineEnd(ls, i, duration));
    const end = boundaries.filter(e => e > peak.at + 8 && e - start <= MAX_LOVED).sort((a, b) => a - b)[0]
      ?? Math.min(duration, start + 30);
    if (end - start >= 8) {
      const cand = finish(start, end, 'most replayed', scoreSection(start, end));
      if (!best || cand.score > best.score + 0.15) return strip(cand);
    }
  }
  return best ? strip(best) : null;
}
const strip = ({ score, ...rest }) => rest;

export async function findLovedClip({ title, artist, lines, duration, chorusRanges, videoId }) {
  try {
    const markers = await heatForSong({ title, artist, duration, videoId });
    if (!markers?.length) return null;
    return lovedWindow({ lines, duration, chorusRanges, markers });
  } catch { return null; } // any failure = previous picker, never break prepare
}
