// Verifies the Cloudflare Access JWT (Cf-Access-Jwt-Assertion) inside the Function.
// Access already blocks unauthenticated visitors at the edge; this second check makes sure
// nobody can reach the API through an unprotected hostname (e.g. a preview *.pages.dev URL).

let certCache = { team: null, keys: null, fetchedAt: 0 };
const CERT_TTL_MS = 60 * 60 * 1000;

function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4;
  if (pad) s += '='.repeat(4 - pad);
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodePart(part) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(part)));
}

export function normalizeTeam(team) {
  return String(team || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

async function getKeys(team, force = false) {
  const now = Date.now();
  if (!force && certCache.keys && certCache.team === team && now - certCache.fetchedAt < CERT_TTL_MS) {
    return certCache.keys;
  }
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`certs fetch failed (${res.status})`);
  const { keys } = await res.json();
  if (!Array.isArray(keys)) throw new Error('certs response has no keys');
  certCache = { team, keys, fetchedAt: now };
  return keys;
}

export async function verifyAccessJwt(token, env) {
  const team = normalizeTeam(env.TEAM_DOMAIN);
  const aud = String(env.POLICY_AUD || '').trim();
  if (!team || !aud) throw new Error('TEAM_DOMAIN / POLICY_AUD not configured');

  const parts = String(token).split('.');
  if (parts.length !== 3) throw new Error('malformed token');
  const header = decodePart(parts[0]);
  const payload = decodePart(parts[1]);
  if (header.alg !== 'RS256') throw new Error('unexpected alg');

  let keys = await getKeys(team);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    // keys rotate; refetch once
    keys = await getKeys(team, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error('unknown signing key');

  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    b64urlToBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!valid) throw new Error('bad signature');

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp < now) throw new Error('token expired');
  if (typeof payload.nbf === 'number' && payload.nbf > now + 60) throw new Error('token not yet valid');
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(aud)) throw new Error('wrong audience');
  if (payload.iss !== `https://${team}`) throw new Error('wrong issuer');
  if (!payload.email) throw new Error('token has no email');

  return payload;
}
