# Videeo on Render + Cloudflare Pages (2026-12-30)

Vercel team paused (Fluid CPU, Videeo 81%) until 2027-01-29, so:
- Frontend: Cloudflare Pages project `foxy-videeo` (static export) on
  videeo.litfoxy.space; `_worker.js` proxies `/api/*` to the Render backend
  via Pages env `VIDEEO_BACKEND_URL`.
- Backend: this repo as a Render free web service (512MB / 0.1 CPU,
  sleeps after 15min idle). UptimeRobot should ping
  `https://<service>.onrender.com/api/health` every 5min to keep it awake.

## Foxy steps (~2min)
1. Render dashboard → New → Blueprint → `littlefoxy067/foxy-codelyrics` → Apply (free).
2. Paste `WOLF_API_KEY` value in the env box (never in chat).
3. Send lunar the `*.onrender.com` URL → lunar sets `VIDEEO_BACKEND_URL`
   on Pages + redeploys, then clip test on videeo.litfoxy.space.
4. UptimeRobot: HTTP monitor on the onrender `/api/health`, 5min interval.

## Honest limits
- 0.1 CPU rendering is SLOW: a clip that took ~30s on Vercel parallel
  chunks will take minutes here. Concurrency capped at 2 (page + server
  queue) so the 512MB instance does not OOM.
- 5GB/month outbound bandwidth on Render free: each clip download counts.
- Sync code (`lib/codeLyrics.js`, cb1650a baseline) untouched by migration.
