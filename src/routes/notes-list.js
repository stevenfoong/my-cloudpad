import { json } from '../../lib/http.js';

// GET /api/notes -> list of the signed-in user's notes (no content)
export async function onRequestGet({ env, data }) {
  const { results } = await env.DB.prepare(
    `SELECT id, title, status, version, updated_at, length(content) AS size
       FROM notes
      WHERE owner = ? AND deleted_at IS NULL
      ORDER BY updated_at DESC`,
  )
    .bind(data.user)
    .all();
  return json({ notes: results });
}
