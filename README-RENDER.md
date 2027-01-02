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


## Backend lock + SSRF guard (2027-01-02)
- Direct backend use is locked when `VIDEEO_BACKEND_SECRET` is set on
  the backend: `/api/prepare|chunk|generate|stitch` require header
  `x-videeo-secret` with the same value (constant-time compare).
  `/api/health` and `/api/suggest` stay open (health checks / cached
  catalog search). Unset env = open backend = rollout/rollback switch.
- The Cloudflare Pages proxy (`pages-proxy/_worker.js` in the deploy
  folder) adds the header from its own `VIDEEO_BACKEND_SECRET` env,
  rejects cross-site browser calls (Origin/Referer/Sec-Fetch-Site),
  and rate-limits per IP. FOXY BOT sends the header from its
  `VIDEEO_BACKEND_SECRET` env when set (lib only, never in commands);
  without it the bot still works through the public proxy, only the
  direct Render fallback needs the secret once Render has it set.
- Audio downloads (pasted links AND provider URLs) go through
  `lib/ssrfGuard.js`: https only, port 443, no credentials, DNS
  answers must all be public (private/loopback/link-local/CGNAT/
  documentation/multicast blocked, v4+v6+mapped), connection pinned
  to the validated IP, redirects re-validated per hop (max 5), body
  streamed under a 60MB cap, overall timeout. Pasted `http://` audio
  links no longer work — use the https version of the link.
- Rollback: unset `VIDEEO_BACKEND_SECRET` on the backend (Solare:
  delete the line/file, restart; Render: delete env, redeploy) to
  reopen direct access instantly without a code change. Full code
  rollback: revert the security commit on GitHub, then Solare UPDATE
  + restart and Render redeploy; Pages proxy rollback is redeploying
  the previous `_worker.js` with the same static assets.
- Rotate the secret by setting the new value on Pages + Solare +
  Render + bot env together, then restart/redeploy each; during the
  gap the proxy/bot get 401s, so do Pages last or accept a short
  outage. Never commit the value or paste it in chat.
