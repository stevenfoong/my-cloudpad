// Small self-migration so a new deploy never breaks on an older database.
// Runs once per Worker instance (cheap PRAGMA), adds missing columns.
export const STATUSES = ['draft', 'ready', 'done'];

let ready = null;

export function ensureSchema(env) {
  if (!ready) {
    ready = migrate(env).catch((e) => {
      ready = null; // retry on the next request
      throw e;
    });
  }
  return ready;
}

async function migrate(env) {
  const { results } = await env.DB.prepare('PRAGMA table_info(notes)').all();
  const cols = new Set(results.map((r) => r.name));
  if (!cols.has('status')) {
    try {
      await env.DB.prepare("ALTER TABLE notes ADD COLUMN status TEXT NOT NULL DEFAULT 'draft'").run();
    } catch (e) {
      // another instance may have added it at the same moment
      if (!/duplicate column/i.test(e.message)) throw e;
    }
  }
}
