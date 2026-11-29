# CloudPad

A notepad in the browser that keeps your drafts in Cloudflare. Start a script on one device and carry on with it on another.

- **Autosave**: saves to D1 at most every 30 s while there are unsaved changes, and whenever you switch away from or close the tab. The **Save** button (or Ctrl+S) saves straight away; it turns blue while there are unsaved changes.
- **Nothing lost**: every keystroke is also kept on the device. Closing the tab, losing Wi-Fi or an expired login doesn't lose text. Unsynced edits are pushed the next time you open the page.
- **Safe across devices**: each save carries a version number. If another device changed the note in the meantime, you get a choice instead of a silent overwrite: load the other device's version, keep yours as a copy, or overwrite.
- **Status** per note: Draft (yellow), Ready (green), Done (blue), set from the dropdown next to the title and shown on the title in the sidebar. Status is saved instantly and separately from the text, so changing it never causes an edit conflict.
- **Script-friendly**: monospace text. Tab inserts 2 spaces, 4 spaces or a tab character (you choose). Shift+Tab outdents. Enter keeps the current indent. There's a word-wrap toggle, Copy-all, a line/column readout, several notes, and it works on phones.
- **Login** is handled by Cloudflare Access (Worker Access on all traffic). There is no login code in the app. Optional strict mode also verifies the Access token in the Worker.

Runs on the Cloudflare free tier: a Worker with static assets, D1 (100k writes/day) and Access (free for up to 50 users).

## Deploy from the dashboard (Workers Builds)

1. **D1**: go to Storage & Databases → D1 → Create and name it `cloudpad`. Run `schema.sql` in its Console. Later schema changes, such as the `status` column, are added by the Worker itself on first run. Put the Database ID in `wrangler.toml` → `database_id`.
2. **Worker**: go to Workers & Pages → Create → Import a repository and pick this repo. The project name must match `name =` in `wrangler.toml` (`my-cloudpad`). Leave the build and deploy commands at their defaults (`npx wrangler deploy`).
3. **Access**: on the Worker, go to Settings → Domains & Routes and turn on **Worker Access** for all traffic (production and previews). Add a policy that allows your email (email OTP or Google login both work). The Worker reads your email from the `Cf-Access-Authenticated-User-Email` header that Access adds.

Any custom domain you add later must also be behind Access. A hostname that reaches the Worker without going through Access would let someone fake that header.

**Optional strict mode**: fill in `TEAM_DOMAIN` and `POLICY_AUD` under `[vars]` in `wrangler.toml`. The Worker then also verifies the Access token's signature.

## Deploy from the CLI instead

```bash
npm install
npx wrangler login
npx wrangler d1 create cloudpad          # paste id into wrangler.toml
npx wrangler d1 execute cloudpad --remote --file=schema.sql
npx wrangler deploy
```

### Custom domain (optional)

On the Worker, go to Settings → Domains & Routes → Add → Custom domain, e.g. `notes.ecsmy.com`. Then add the same hostname to the Access application.

## Run locally

```bash
cp .dev.vars.example .dev.vars          # DEV_NO_AUTH=true (only honoured on localhost)
npx wrangler d1 execute cloudpad --local --file=schema.sql
npx wrangler dev                         # http://localhost:8787
```

## Notes

- **Limits**: 1 MB per note (D1 rows max out at about 2 MB). Typing in many bursts uses roughly 1 write per pause, which is far below the 100k/day free limit.
- **Deleted notes** are soft-deleted. To restore one:
  ```bash
  npx wrangler d1 execute cloudpad --remote --command \
    "SELECT id,title,deleted_at FROM notes WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 20"
  npx wrangler d1 execute cloudpad --remote --command "UPDATE notes SET deleted_at=NULL WHERE id='<id>'"
  ```
- **Backup**: `npx wrangler d1 export cloudpad --remote --output=cloudpad-backup.sql`
- **Several users**: each Access email only sees its own notes. To share with someone, add their email to the Access policy.

## Files

```
public/              index.html, app.js (editor + sync logic), style.css  (served as static assets)
src/worker.js        entry point: routes /api/*, serves everything else from public/
src/middleware.js    reads the Access email header (optional JWT verification)
src/routes/          notes-list.js (list), note.js (get/save/delete)
lib/                 auth.js (JWT verify), http.js
schema.sql           D1 table
wrangler.toml        bindings + Access settings
```
