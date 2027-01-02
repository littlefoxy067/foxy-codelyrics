// Backend lock (security fix 2027-01-02): the Videeo backend hosts
// (Solare plain-HTTP allocation, Render) must not be usable directly,
// bypassing the Cloudflare Pages proxy on videeo.litfoxy.space.
//
// When VIDEEO_BACKEND_SECRET is set on the backend, every API route
// except /api/health requires the same value in the x-videeo-secret
// header. The Pages proxy adds it server-side; the FOXY BOT adds it
// from its own env when set (lib/videeoClient.js in the bot repo).
// When the env var is NOT set the backend stays open: that is the
// rollout/rollback switch, so code can deploy before the secret is
// configured everywhere without breaking the live site or bot.
// /api/health stays open on purpose: Render health checks and the
// DNS guard poll it, and it only reports ok/chunk profile.
import { createHash, timingSafeEqual } from 'crypto';

const digest = (v) => createHash('sha256').update(String(v)).digest();

// Returns null when the request may proceed, or a 401 Response.
export function backendAuthError(req) {
  const secret = process.env.VIDEEO_BACKEND_SECRET;
  if (!secret) return null;
  const given = req.headers.get('x-videeo-secret') || '';
  if (!given || !timingSafeEqual(digest(given), digest(secret))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  return null;
}
