import { json } from '../../lib/http.js';
import { STATUSES } from '../../lib/schema.js';

const MAX_CONTENT_BYTES = 1_000_000; // D1 rows max out at ~2 MB; keep well under
const MAX_TITLE = 200;
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;

function getNote(env, owner, id) {
  return env.DB.prepare(
    `SELECT id, title, content, status, version, created_at, updated_at
       FROM notes
      WHERE id = ? AND owner = ? AND deleted_at IS NULL`,
  )
    .bind(id, owner)
    .first();
}

// GET /api/notes/:id
export async function onRequestGet({ env, data, params }) {
  if (!ID_RE.test(params.id)) return json({ error: 'bad_id' }, 400);
  const note = await getNote(env, data.user, params.id);
  if (!note) return json({ error: 'not_found' }, 404);
  return json({ note });
}

// PUT /api/notes/:id  { title, content, base_version }
//   base_version = 0              -> create
//   base_version = current version -> update (version + 1)
//   anything else                  -> 409 with the server copy
export async function onRequestPut({ request, env, data, params }) {
  const id = params.id;
  if (!ID_RE.test(id)) return json({ error: 'bad_id' }, 400);
  if (!(request.headers.get('Content-Type') || '').includes('application/json')) {
    return json({ error: 'expected_json' }, 415);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'bad_json' }, 400);
  }

  const title = typeof body.title === 'string' ? body.title.slice(0, MAX_TITLE) : '';
  const content = typeof body.content === 'string' ? body.content : null;
  const base = Number.isInteger(body.base_version) ? body.base_version : null;
  const status = STATUSES.includes(body.status) ? body.status : 'draft'; // only used on create
  if (content === null || base === null || base < 0) return json({ error: 'bad_request' }, 400);
  if (new TextEncoder().encode(content).length > MAX_CONTENT_BYTES) {
    return json({ error: 'too_large', limit: MAX_CONTENT_BYTES }, 413);
  }

  const now = Date.now();
  let changes = 0;

  if (base === 0) {
    const r = await env.DB.prepare(
      `INSERT INTO notes (id, owner, title, content, status, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    )
      .bind(id, data.user, title, content, status, now, now)
      .run();
    changes = r.meta.changes;
  } else {
    const r = await env.DB.prepare(
      `UPDATE notes
          SET title = ?, content = ?, version = version + 1, updated_at = ?
        WHERE id = ? AND owner = ? AND version = ? AND deleted_at IS NULL`,
    )
      .bind(title, content, now, id, data.user, base)
      .run();
    changes = r.meta.changes;
  }

  if (changes === 1) return json({ id, version: base + 1, updated_at: now });

  const current = await getNote(env, data.user, id);
  if (!current) return json({ error: 'not_found' }, 404);
  return json({ error: 'conflict', note: current }, 409);
}

// DELETE /api/notes/:id  (soft delete; restore via SQL if needed)
export async function onRequestDelete({ env, data, params }) {
  if (!ID_RE.test(params.id)) return json({ error: 'bad_id' }, 400);
  const r = await env.DB.prepare(
    `UPDATE notes SET deleted_at = ? WHERE id = ? AND owner = ? AND deleted_at IS NULL`,
  )
    .bind(Date.now(), params.id, data.user)
    .run();
  return json({ ok: true, deleted: r.meta.changes });
}

// PUT /api/notes/:id/status  { status }
// Saved on its own: no version bump, so changing status never conflicts with text edits.
export async function onStatusPut({ request, env, data, params }) {
  if (!ID_RE.test(params.id)) return json({ error: 'bad_id' }, 400);
  if (!(request.headers.get('Content-Type') || '').includes('application/json')) {
    return json({ error: 'expected_json' }, 415);
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'bad_json' }, 400);
  }
  if (!STATUSES.includes(body.status)) return json({ error: 'bad_status', allowed: STATUSES }, 400);
  const r = await env.DB.prepare(
    `UPDATE notes SET status = ? WHERE id = ? AND owner = ? AND deleted_at IS NULL`,
  )
    .bind(body.status, params.id, data.user)
    .run();
  if (r.meta.changes !== 1) return json({ error: 'not_found' }, 404);
  return json({ id: params.id, status: body.status });
}
