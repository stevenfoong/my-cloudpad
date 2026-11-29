# CloudPad

A notepad in the browser that keeps your drafts in Cloudflare. Start a script on one device and carry on with it on another.

- **Autosave**: saves to D1 1.5 s after you stop typing. Ctrl+S saves straight away.
- **Nothing lost**: every keystroke is also kept on the device. Closing the tab, losing Wi-Fi or an expired login doesn't lose text. Unsynced edits are pushed the next time you open the page.
- **Safe across devices**: each save carries a version number. If another device changed the note in the meantime, you get a choice instead of a silent overwrite: load the other device's version, keep yours as a copy, or overwrite.
- **Script-friendly**: monospace text. Tab inserts 2 spaces, 4 spaces or a tab character (you choose). Shift+Tab outdents. Enter keeps the current indent. There's a word-wrap toggle, Copy-all, a line/column readout, several notes, and it works on phones.
- **Login** is handled by Cloudflare Access. The API also checks the Access token, so a preview `*.pages.dev` URL can't be used to get around the login.

Runs on the Cloudflare free tier: a Worker with static assets, D1 (100k writes/day) and Access (free for up to 50 users).

## Deploy from the dashboard (Workers Builds)

1. **D1**: go to Storage & Databases → D1 → Create and name it `cloudpad`. Run `schema.sql` in its Console. Put the Database ID in `wrangler.toml` → `database_id`.
2. **Worker**: go to Workers & Pages → Create → Import a repository and pick this repo. The project name must match `name =` in `wrangler.toml` (`my-cloudpad`). Leave the build and deploy commands at their defaults (`npx wrangler deploy`).
3. **Access**: Zero Trust → Access → Applications → Add → Self-hosted.
   - Domain: `my-cloudpad.<your-subdomain>.workers.dev`, plus your custom domain if you use one.
   - Policy: **Allow**, with **Emails** set to your address.
   - Copy the application's **AUD tag**.
   (Or, on the Worker's Settings → Domains & Routes, turn on Cloudflare Access for workers.dev, then check that the policy includes your email.)
4. Put two values in `wrangler.toml`: `TEAM_DOMAIN` (shown under Zero Trust → Settings, e.g. `yourteam.cloudflareaccess.com`) and `POLICY_AUD`. Commit, and the Worker redeploys on its own.

Until both values are set, the API returns **401**. That's expected: nothing is open to the public.

Optional: in the Worker's Settings → Domains & Routes, turn off **Preview URLs**. The API already refuses them, because they carry no Access token.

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
src/middleware.js    Access JWT check
src/routes/          notes-list.js (list), note.js (get/save/delete)
lib/                 auth.js (JWT verify), http.js
schema.sql           D1 table
wrangler.toml        bindings + Access settings
```
