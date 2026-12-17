# 🦊 FOXY CodeLyrics

Lyrics typed as **big JavaScript** filling the screen — word-by-word in vocal
sync, tilting/whip camera, zoom-outs, glitch, autocomplete ghost text, error
squiggles. One fox at the top. 720×1280 vertical MP4.

## How it works (Vercel-only, wakes on request)

No always-on server. A request wakes Vercel functions:

1. `POST /api/prepare` — downloads the audio, probes its real duration, and
   picks the LRCLIB synced-lyrics version whose duration matches that exact
   recording (album vs official-video cuts differ by seconds — matching
   duration is what keeps sync honest). Returns a plan split into 30s chunks.
2. `POST /api/chunk` — renders one 30s chunk (sharp SVG frames → ffmpeg).
   The web UI calls all chunks **in parallel** (4 at a time), so a full song
   takes about as long as a few chunks, not the whole song serially.
3. `POST /api/stitch` — concatenates chunk MP4s into the final video.

One-shot API for clips (and short full songs):

```bash
curl -X POST https://YOUR-DOMAIN/api/generate \
  -H 'content-type: application/json' \
  -d '{"query":"Shape of You by Ed Sheeran","mode":"clip"}' \
  -o video.mp4
```

`mode:"full"` renders the whole song (chunks in parallel inside the request).
For long songs use prepare → chunk (parallel) → stitch so each chunk gets its
own function invocation and timeout budget.

Audio input: optional. With no `audioUrl`/upload the song is fetched by query server-side (yt-search + Wolvarex apix; set `WOLF_API_KEY` env on Vercel for real quota, otherwise the provider shared test key 5/day). Chorus sections are auto-detected only when a >=3-line block repeats verbatim, and get `await chorus.sing(` + CHORUS badge styling
(multipart). Note Vercel's ~4.5MB request-body limit for uploads/chunk
stitching; audio links avoid it.

## Deploy

1. Import this repo into Vercel (Next.js, no env vars needed).
2. Add your domain in Vercel → Settings → Domains.
3. Done — functions sleep until a request arrives.

Function config (`vercel.json`): 300s max duration, 2048MB (Hobby limit) memory.
On Vercel Hobby, max duration caps lower — clips still work; full songs may
need Pro or the parallel chunk flow.

## Local

```bash
npm install
npm run dev
```

Renderer: `lib/codeLyrics.js` (shared with FOXY BOT's `6codelyrics`),
server helpers in `lib/server.js`. Lyrics: LRCLIB (free, synced).
Only render songs you have the rights to use.
