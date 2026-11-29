// Worker entry: static files come from ./public (assets binding), /api/* goes through
// the Access check in middleware.js and then to the note handlers.
import { onRequest as authMiddleware } from './middleware.js';
import * as notesList from './routes/notes-list.js';
import * as note from './routes/note.js';
import { json } from '../lib/http.js';
import { APP_VERSION } from '../public/version.js';
import { ensureSchema } from '../lib/schema.js';

const HANDLER = { GET: 'onRequestGet', PUT: 'onRequestPut', DELETE: 'onRequestDelete' };

function decodeId(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return ''; // handler rejects as bad_id
  }
}

function match(pathname) {
  if (pathname === '/api/notes' || pathname === '/api/notes/') return { mod: notesList, params: {} };
  const st = pathname.match(/^\/api\/notes\/([^/]+)\/status$/);
  if (st) return { mod: { onRequestPut: note.onStatusPut }, params: { id: decodeId(st[1]) } };
  const m = pathname.match(/^\/api\/notes\/([^/]+)$/);
  if (m) return { mod: note, params: { id: decodeId(m[1]) } };
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    // Public diagnostics (still behind Worker Access): which code is live, and whether
    // Access is passing the user's identity through.
    if (url.pathname === '/api/version') {
      const meta = env.CF_VERSION_METADATA || {};
      return json({
        version: APP_VERSION,
        deployed_at: meta.timestamp || null,
        version_id: meta.id || null,
        access: {
          email_header: Boolean(request.headers.get('Cf-Access-Authenticated-User-Email')),
          token: Boolean(request.headers.get('Cf-Access-Jwt-Assertion')),
        },
      });
    }

    const context = { request, env, params: {}, data: {} };
    // Auth runs first for every /api/* path, so unauthenticated callers learn nothing about routes.
    context.next = async () => {
      const route = match(url.pathname);
      if (!route) return json({ error: 'not_found' }, 404);
      const fn = route.mod[HANDLER[request.method]];
      if (!fn) return json({ error: 'method_not_allowed' }, 405);
      context.params = route.params;
      await ensureSchema(env);
      return fn(context);
    };
    return authMiddleware(context);
  },
};
