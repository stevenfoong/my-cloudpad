// Worker entry: static files come from ./public (assets binding), /api/* goes through
// the Access check in middleware.js and then to the note handlers.
import { onRequest as authMiddleware } from './middleware.js';
import * as notesList from './routes/notes-list.js';
import * as note from './routes/note.js';
import { json } from '../lib/http.js';

const HANDLER = { GET: 'onRequestGet', PUT: 'onRequestPut', DELETE: 'onRequestDelete' };

function match(pathname) {
  if (pathname === '/api/notes' || pathname === '/api/notes/') return { mod: notesList, params: {} };
  const m = pathname.match(/^\/api\/notes\/([^/]+)$/);
  if (m) {
    try {
      return { mod: note, params: { id: decodeURIComponent(m[1]) } };
    } catch {
      return { mod: note, params: { id: '' } }; // handler rejects as bad_id
    }
  }
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    const context = { request, env, params: {}, data: {} };
    // Auth runs first for every /api/* path, so unauthenticated callers learn nothing about routes.
    context.next = async () => {
      const route = match(url.pathname);
      if (!route) return json({ error: 'not_found' }, 404);
      const fn = route.mod[HANDLER[request.method]];
      if (!fn) return json({ error: 'method_not_allowed' }, 405);
      context.params = route.params;
      return fn(context);
    };
    return authMiddleware(context);
  },
};
