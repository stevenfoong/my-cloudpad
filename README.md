# CloudPad

A notepad in the browser that keeps your drafts in Cloudflare. Start a script on one device and carry on with it on another.

- **Autosave**: saves to D1 1.5 s after you stop typing. Ctrl+S saves straight away.
- **Nothing lost**: every keystroke is also kept on the device. Closing the tab, losing Wi-Fi or an expired login doesn't lose text. Unsynced edits are pushed the next time you open the page.
- **Safe across devices**: each save carries a version number. If another device changed the note in the meantime, you get a choice instead of a silent overwrite: load the other device's version, keep yours as a copy, or overwrite.
- **Script-friendly**: monospace text. Tab inserts 2 spaces, 4 spaces or a tab character (you choose). Shift+Tab outdents. Enter keeps the current indent. There's a word-wrap toggle, Copy-all, a line/column readout, several notes, and it works on phones.
- **Login** is handled by Cloudflare Access. The API also checks the Access token, so a preview `*.pages.dev` URL can't be used to get around the login.

Runs on the Cloudflare free tier: Pages, D1 (100k writes/day) and Access (free for up to 50 users).

## Deploy (about 15 minutes)

You need Node.js 18 or newer.

```bash
cd cloudpad
npm install
npx wrangler login

# 1. Create the database, then paste the database_id it prints into wrangler.toml
npx wrangler d1 create cloudpad
npx wrangler d1 execute cloudpad --remote --file=schema.sql

# 2. Create the Pages project and deploy
npx wrangler pages project create cloudpad --production-branch main
npx wrangler pages deploy
```

At this point the site is up, but the API returns **401** until Access is set up. That's expected: nothing is open to the public.

### 3. Protect it with Cloudflare Access

1. Go to **Zero Trust → Access → Applications → Add an application → Self-hosted**.
2. Add the hostname `cloudpad.pages.dev`, plus your custom domain if you use one (e.g. `notes.ecsmy.com`).
3. Add a policy: **Allow**, with **Emails** set to your address. Login can be your Google account or a one-time PIN.
4. Set the session duration you want, e.g. 1 month, so you aren't asked to sign in all the time.
5. Save. Open the application and copy its **Application Audience (AUD) Tag**.
6. Put two values in `wrangler.toml`:
   - `TEAM_DOMAIN = "<your-team>.cloudflareaccess.com"` (shown under Zero Trust → Settings → Custom Pages / Team domain)
   - `POLICY_AUD = "<the AUD tag>"`
7. Run `npx wrangler pages deploy` again.

Optional: in the Pages project, go to **Settings → General** and turn on **Enable access policy** to put Access in front of preview deployments too.

Open `https://cloudpad.pages.dev`, sign in, and start typing.

### Custom domain (optional)

In the Pages project, go to **Custom domains → Set up a domain** and enter e.g. `notes.ecsmy.com`. Then add the same hostname to the Access application.

## Run locally

```bash
cp .dev.vars.example .dev.vars          # DEV_NO_AUTH=true (only honoured on localhost)
npx wrangler d1 execute cloudpad --local --file=schema.sql
npx wrangler pages dev                   # http://localhost:8788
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
public/              index.html, app.js (editor + sync logic), style.css
functions/api/       _middleware.js (Access JWT check), notes/index.js (list), notes/[id].js (get/save/delete)
lib/                 auth.js (JWT verify), http.js
schema.sql           D1 table
wrangler.toml        bindings + Access settings
```
