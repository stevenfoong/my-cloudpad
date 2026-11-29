import { verifyAccessJwt } from '../../lib/auth.js';
import { json, getCookie } from '../../lib/http.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  // Reject cross-site writes (belt and braces on top of SameSite cookies + JSON preflight).
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return json({ error: 'bad_origin' }, 403);
  }

  // Local development only: `wrangler pages dev` with DEV_NO_AUTH=true in .dev.vars.
  // Ignored on any non-localhost hostname, so it can't open up production by accident.
  if (env.DEV_NO_AUTH === 'true' && LOCAL_HOSTS.has(url.hostname)) {
    context.data.user = 'dev@local';
  } else {
    const token = request.headers.get('Cf-Access-Jwt-Assertion') || getCookie(request, 'CF_Authorization');
    if (!token) return json({ error: 'unauthenticated' }, 401);
    try {
      const payload = await verifyAccessJwt(token, env);
      context.data.user = String(payload.email).toLowerCase();
    } catch (e) {
      return json({ error: 'unauthenticated', detail: e.message }, 401);
    }
  }

  try {
    return await context.next();
  } catch (e) {
    return json({ error: 'server_error', detail: e.message }, 500);
  }
}
