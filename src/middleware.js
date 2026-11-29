import { verifyAccessJwt } from '../lib/auth.js';
import { json, getCookie } from '../lib/http.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// Reads the email claim from the Access token without verifying it (Access already did,
// at the edge). Fallback for when the email header isn't present.
function emailFromToken(token) {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (part.length % 4)) % 4);
    const payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));
    return typeof payload.email === 'string' ? payload.email : null;
  } catch {
    return null;
  }
}

function strictMode(env) {
  const t = String(env.TEAM_DOMAIN || ''), a = String(env.POLICY_AUD || '');
  return Boolean(t && a && !t.includes('REPLACE') && !a.includes('REPLACE'));
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  // Reject cross-site writes (belt and braces on top of SameSite cookies + JSON preflight).
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return json({ error: 'bad_origin' }, 403);
  }

  // Local development only: `wrangler dev` with DEV_NO_AUTH=true in .dev.vars.
  // Ignored on any non-localhost hostname, so it can't open up production by accident.
  if (env.DEV_NO_AUTH === 'true' && LOCAL_HOSTS.has(url.hostname)) {
    context.data.user = 'dev@local';
  } else if (strictMode(env)) {
    // Optional extra check: verify the Access JWT signature (set TEAM_DOMAIN + POLICY_AUD).
    const token = request.headers.get('Cf-Access-Jwt-Assertion') || getCookie(request, 'CF_Authorization');
    if (!token) return json({ error: 'unauthenticated' }, 401);
    try {
      const payload = await verifyAccessJwt(token, env);
      context.data.user = String(payload.email).toLowerCase();
    } catch (e) {
      return json({ error: 'unauthenticated', detail: e.message }, 401);
    }
  } else {
    // Default: Cloudflare Access (Worker Access, all traffic) has already authenticated the
    // request at the edge and adds this header. Only safe while every hostname that routes
    // to this Worker is behind Access.
    const email = request.headers.get('Cf-Access-Authenticated-User-Email') ||
      emailFromToken(request.headers.get('Cf-Access-Jwt-Assertion'));
    if (!email) {
      return json({ error: 'unauthenticated', detail: 'no Access identity on request (is Access in front of this hostname?)' }, 401);
    }
    context.data.user = email.trim().toLowerCase();
  }

  try {
    return await context.next();
  } catch (e) {
    return json({ error: 'server_error', detail: e.message }, 500);
  }
}
