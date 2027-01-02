// SSRF guard for server-side audio downloads (security fix 2027-01-02).
//
// Every URL fetched here is either user-supplied (pasted audio link) or
// provider-supplied (apix/Casper/BK9 resolve results), so treat all of
// them as hostile:
//   - https only, port 443 only, no embedded credentials
//   - hostname must not be localhost / *.local / *.internal
//   - DNS is resolved first and EVERY answer must be a public address
//     (private, loopback, link-local, CGNAT, documentation, multicast
//     and reserved ranges are blocked, IPv4 and IPv6, including
//     IPv4-mapped IPv6)
//   - the connection is pinned to a validated address via a custom
//     lookup, so a second DNS answer cannot rebind to a private IP
//     between check and connect (TLS still verifies the hostname)
//   - redirects are followed manually (max 5) and every hop goes
//     through the same validation
//   - the body is streamed with a hard size cap enforced while
//     reading, never buffered first and checked after
//   - one overall timeout covers DNS + all hops + body
import https from 'https';
import dns from 'dns/promises';
import net from 'net';
import zlib from 'zlib';

export const MAX_AUDIO_BYTES = 60 * 1024 * 1024;

function ipv4ToInt(ip) {
  const p = ip.split('.');
  if (p.length !== 4) return null;
  let n = 0;
  for (const part of p) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const v = Number(part);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

const V4_BLOCKED = [
  ['0.0.0.0', 8],        // "this host" / software
  ['10.0.0.0', 8],       // private
  ['100.64.0.0', 10],    // CGNAT shared address space
  ['127.0.0.0', 8],      // loopback
  ['169.254.0.0', 16],   // link-local (cloud metadata)
  ['172.16.0.0', 12],    // private
  ['192.0.0.0', 24],     // IETF protocol assignments
  ['192.0.2.0', 24],     // TEST-NET-1 documentation
  ['192.88.99.0', 24],   // deprecated 6to4 relay anycast
  ['192.168.0.0', 16],   // private
  ['198.18.0.0', 15],    // benchmarking
  ['198.51.100.0', 24],  // TEST-NET-2 documentation
  ['203.0.113.0', 24],   // TEST-NET-3 documentation
  ['224.0.0.0', 4],      // multicast
  ['240.0.0.0', 4],      // reserved + broadcast
];

export function isBlockedIp(ip) {
  const kind = net.isIP(ip);
  if (kind === 4) {
    const n = ipv4ToInt(ip);
    if (n == null) return true;
    return V4_BLOCKED.some(([base, bits]) => {
      const b = ipv4ToInt(base);
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      return (n & mask) === (b & mask);
    });
  }
  if (kind === 6) {
    const lower = ip.toLowerCase();
    // IPv4-mapped / compatible: judge by the embedded IPv4 address.
    const mapped = lower.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/) || lower.match(/^::(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isBlockedIp(mapped[1]);
    if (lower === '::' || lower === '::1') return true;               // unspecified / loopback
    if (/^fe[89ab]/.test(lower)) return true;                          // fe80::/10 link-local
    if (/^f[cd]/.test(lower)) return true;                             // fc00::/7 unique-local
    if (lower.startsWith('ff')) return true;                           // ff00::/8 multicast
    if (lower.startsWith('2001:db8:') || lower === '2001:db8::') return true; // documentation
    if (lower.startsWith('64:ff9b:')) return true;                     // NAT64 embeds IPv4
    if (lower.startsWith('2002:')) return true;                        // 6to4 embeds IPv4
    if (lower.startsWith('100:')) return true;                         // discard-only 100::/64
    return false;
  }
  return true; // not an IP at all: block
}

// Validate one URL and resolve its hostname. Returns { url, addresses }
// where addresses are the validated public IPs to pin the connection to.
export async function validatePublicHttpsUrl(raw) {
  let url;
  try { url = new URL(String(raw || '')); } catch { throw new Error('audioUrl must be a direct https audio link'); }
  if (url.protocol !== 'https:') throw new Error('audioUrl must be an https link (http links are not accepted)');
  if (url.username || url.password) throw new Error('audioUrl must not contain credentials');
  if (url.port && url.port !== '443') throw new Error('audioUrl must use the standard https port');
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') ||
      host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa'))
    throw new Error('audioUrl host is not allowed');
  let addresses;
  if (net.isIP(host)) {
    addresses = [{ address: host, family: net.isIP(host) }];
  } else {
    let records;
    try { records = await dns.lookup(host, { all: true, verbatim: true }); }
    catch { throw new Error('audioUrl host could not be resolved'); }
    if (!records?.length) throw new Error('audioUrl host could not be resolved');
    addresses = records;
  }
  // If ANY answer is non-public the name is unsafe (rebinding / split
  // answers): refuse the whole fetch instead of picking a good one.
  for (const { address } of addresses) {
    if (isBlockedIp(address)) throw new Error('audioUrl host is not allowed');
  }
  return { url, addresses };
}

function requestOnce(url, addresses, headers, deadline) {
  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new Error('audio download timed out'));
    const pinned = addresses[0];
    const req = https.request({
      protocol: 'https:',
      hostname: url.hostname.replace(/^\[|\]$/g, ''),
      port: 443,
      path: url.pathname + url.search,
      method: 'GET',
      headers: { ...headers, Host: url.host, 'Accept-Encoding': 'identity' },
      servername: net.isIP(url.hostname.replace(/^\[|\]$/g, '')) ? undefined : url.hostname,
      // Pin to the validated address: no second DNS lookup to rebind.
      lookup: (hostname, options, callback) => {
        if (options && options.all) callback(null, addresses);
        else callback(null, pinned.address, pinned.family);
      },
      timeout: remaining,
    }, resolve);
    req.on('timeout', () => req.destroy(new Error('audio download timed out')));
    req.on('error', reject);
    req.end();
  });
}

async function readBodyCapped(res, maxBytes, deadline) {
  const declared = Number(res.headers['content-length'] || 0);
  if (declared > maxBytes) {
    res.destroy();
    throw new Error(`audio file too large (${Math.round(maxBytes / 1024 / 1024)}MB max)`);
  }
  let stream = res;
  const enc = String(res.headers['content-encoding'] || '').toLowerCase();
  if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip());
  else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
  else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > maxBytes) {
      res.destroy();
      throw new Error(`audio file too large (${Math.round(maxBytes / 1024 / 1024)}MB max)`);
    }
    if (Date.now() > deadline) {
      res.destroy();
      throw new Error('audio download timed out');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

// Fetch a URL as a capped Buffer with full SSRF validation on the
// initial URL and every redirect hop. Throws plain, user-safe errors.
export async function fetchPublicHttpsBuffer(rawUrl, {
  headers = {},
  timeoutMs = 60000,
  maxBytes = MAX_AUDIO_BYTES,
  maxRedirects = 5,
} = {}) {
  const deadline = Date.now() + timeoutMs;
  let current = String(rawUrl || '');
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const { url, addresses } = await validatePublicHttpsUrl(current);
    const res = await requestOnce(url, addresses, headers, deadline);
    const status = res.statusCode || 0;
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = res.headers.location;
      res.resume();
      if (!location) throw new Error('audio download failed HTTP ' + status);
      if (hop === maxRedirects) throw new Error('audio download redirected too many times');
      current = new URL(location, url).toString(); // re-validated next hop
      continue;
    }
    if (status < 200 || status >= 300) {
      res.resume();
      throw new Error('audio download failed HTTP ' + status);
    }
    const buffer = await readBodyCapped(res, maxBytes, deadline);
    return { buffer, finalUrl: url.toString(), contentType: res.headers['content-type'] || '' };
  }
  throw new Error('audio download redirected too many times');
}
