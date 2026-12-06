# Haushalt

A small, self-hosted household secretary for **haushalt.co3d.eu**:

- shared **Einkaufsliste** with checkboxes, purchase history and autocomplete,
- shared **To-dos** with an optional due date and push reminders on that date,
- separate mobile-friendly pages for shopping and To-dos,
- **/einstellungen** with a personal reminder time and session management,
- passwordless e-mail login with a whitelist,
- **/admin/users** for managing the whitelist and **/admin/sessions** for active
  sessions and pending login requests,
- SQLite for all data (users, login tokens, history, push subscriptions, VAPID
  keys),
- installable PWA with Web Push notifications.

Built with Node.js 24, Express, `node:sqlite` (no native database dependency),
`web-push` and `nodemailer`.

## Quick start (development)

```bash
cp .env.example .env
npm install
npm run dev
```

Open <http://localhost:3000>.

On the first start the SQLite database is created at `data/haushalt.sqlite` and
one admin is seeded:

```text
haushalt-admin@co3d.eu
```

If `SMTP_HOST` is not configured, the magic link is printed to the console and,
in development, shown as a clickable link on the login page. No mail account is
needed to try the app. Configure SMTP for real login e-mails.

> Do not use the development magic-link exposure in production. It is off when
> `NODE_ENV=production` unless explicitly enabled.

## Production

The repository includes a `Dockerfile` and `docker-compose.yml`.

1. Copy `.env.example` to `.env` and configure:
   - `BASE_URL=https://haushalt.co3d.eu`
   - `TRUST_PROXY=1`
   - SMTP credentials and `MAIL_FROM`
2. Start:

   ```bash
   docker compose up -d --build
   ```

3. Put a TLS reverse proxy in front of the app. With Caddy:

   ```caddyfile
   haushalt.co3d.eu {
       reverse_proxy 127.0.0.1:8080
   }
   ```

   Caddy obtains and renews the certificate automatically. HTTPS is required
   for service workers and Web Push, but not for e-mail.

4. Back up the host directory (`./data` here, `/srv/websites/haushalt/data` on
   the public host) — it contains the database, purchase history, users, push
   subscriptions and the VAPID key pair.

The image listens on **8080**. The external-website manifest runs it as
`1000:1000`, so `/srv/websites/haushalt/data` must be writable by that UID/GID.
The entrypoint also supports starting as root (local compose): it makes `/data`
writable and drops to `node`. In both cases it runs with `umask 027`, producing
group-readable data for the backup ACL.

### Website deployment

`deploy.ps1` publishes to the website contract:

- Publish account: `website-publish`
- Key: `~/.ssh/website-publish`
- Manifest: `website.json`
- Destination: `incoming/haushalt/`
- Deploy marker: `triggers/haushalt.deploy`
- Data: `/srv/websites/haushalt/data` → `/data`

It requires `docker`, `rsync`, `ssh` and `zstd` on `PATH`, and the
`website-publish` key at `~/.ssh/website-publish`:

```powershell
./deploy.ps1
```

The script builds `homelab/haushalt:latest`, checks the labels
(`com.co3d.service=public`, `com.co3d.service.name=haushalt`), writes
`haushalt.tar.zst` plus SHA-256, generates `environment.env` from
`~/.haushalt/config.json`, and rsyncs the bundle to
`website-publish@<host>:incoming/haushalt/`. It then uploads an empty
`haushalt.deploy` marker to `triggers/`. It does not execute commands on the
host; the publish account is restricted to rsync.

`environment.env` is uploaded with mode `600`. The host installs it as
`/srv/websites/haushalt/environment.env`, owned by the host runtime account with
mode `0600`, and passes it to the container with Compose `env_file`. Secrets are
never put in the image or in `website.json`.

For a secrets/config-only change, skip the rebuild:

```powershell
./deploy.ps1 -EnvironmentOnly
```

The host reuses the recorded image and recreates the container with the new
environment.

The host validates the manifest and checksum, loads the image into its rootless
Docker daemon, verifies the tag/labels, renders the compose project and Caddy
route, starts the container, and prunes the previous image. The script checks
`https://haushalt.co3d.eu/healthz` until the new `DEPLOY_REVISION` is live and
`mail: true` is reported. Use `-AllowNoMail` only if you intentionally deploy
without working SMTP. Use `-SkipHealthCheck` if the endpoint is unreachable
from CI.

Use `-Remote`, `-KeyPath`, `-NoCache`, `-EnvironmentOnly`,
`-SkipHealthCheck` or `-AllowNoMail` as needed. Roll back by publishing the
previous commit. Treat the publish key as permission to run any image as the
unprivileged website user: keep it in CI secrets and publish only from trusted
branches.

#### Secret source

`deploy.ps1` reads `~/.haushalt/config.json` (mode `0600`; template:
`config.example.json`) and generates `environment.env`:

```json
{
  "baseUrl": "https://haushalt.co3d.eu",
  "mail": {
    "host": "smtp.mailbox.org",
    "port": 465,
    "secure": true,
    "user": "haushalt-admin@co3d.eu",
    "pass": "mailbox-app-password",
    "from": "Haushalt <haushalt-admin@co3d.eu>"
  }
}
```

The password is base64-encoded as `SMTP_PASS_B64` so quotes, spaces and `#`
survive the env-file format. The generated file is mode `600` locally and on
the publish account; the host installs it mode `0600`. It is not included in
the image archive or in `website.json`/`meta.json`.

Do not put secrets in `website.json` and do not copy `.env` files into the
image. Image layers and archives are retained and readable by anyone with
access to the image store.

The website data directory is `/srv/websites/haushalt/data`. The manifest sets
`runAs: "1000:1000"`, so the container writes as UID/GID 1000. Files are created
with `umask 027` (group-readable) so the backup account's read-only ACL can
read them. Do not switch to a mode/umask that creates `0600` files.

### E-mail delivery

Magic links only work once SMTP configuration reaches the app. Without
`SMTP_HOST` the production container sends nothing and does not print the link;
the login form still returns its generic success message.

`deploy.ps1` reads these values from `~/.haushalt/config.json`:

```json
{
  "baseUrl": "https://haushalt.co3d.eu",
  "mail": {
    "host": "smtp.mailbox.org",
    "port": 465,
    "secure": true,
    "user": "haushalt-admin@co3d.eu",
    "pass": "<mailbox password or app password>",
    "from": "Haushalt <haushalt-admin@co3d.eu>"
  }
}
```

Use port `465` with `SMTP_SECURE=1`; that is implicit TLS. `MAIL_FROM` must be
an address the provider allows you to send as. If the account has two-factor
authentication, create an app password.

Once the secret is in the container, verify it with:

```bash
sudo -u workloads \
  env XDG_RUNTIME_DIR=/run/user/$(id -u workloads) \
  DOCKER_HOST=unix:///run/user/$(id -u workloads)/docker.sock \
  docker ps
```

Then run the test inside the `haushalt` container:

```bash
sudo -u workloads \
  env XDG_RUNTIME_DIR=/run/user/$(id -u workloads) \
  DOCKER_HOST=unix:///run/user/$(id -u workloads)/docker.sock \
  docker exec <haushalt-container> \
  npm run mail:test -- haushalt-admin@co3d.eu
```

### Notification setup

No Google/Firebase, Apple or Mozilla registration is needed. The server
generates a VAPID key pair on first start and stores it in SQLite. You need
HTTPS, a service worker and a user gesture for the permission prompt. On
iPhone/iPad, the site must be added to the Home Screen (iOS 16.4+). See
[docs/notifications.md](docs/notifications.md) for the details and caveats.

## Configuration

All settings can also be provided as environment variables; `.env.example`
contains a commented list.

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` (`8080` in Docker) | HTTP port. |
| `BASE_URL` | request origin | Public origin used in magic links. Set in production. |
| `TRUST_PROXY` | `1` in production | Reverse-proxy hops to trust. |
| `COOKIE_SECURE` | inferred | Force `Secure` cookies on/off. |
| `DATA_DIR` | `./data` | Directory for the SQLite file. |
| `DB_PATH` | `$DATA_DIR/haushalt.sqlite` | Explicit database path. |
| `HOUSEHOLD_TIMEZONE` | `Europe/Berlin` | Time zone for dates/reminders. |
| `REMINDER_HOUR` | `8` | Default local hour for reminders; each user can override it in the settings page. |
| `LOGIN_TTL_MINUTES` | `15` | Magic-link lifetime. |
| `SESSION_DAYS` | `365` | Session lifetime (up to one year). |
| `ADMIN_EMAIL` | `haushalt-admin@co3d.eu` | Seeded once, only for a new database. |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` | – | SMTP transport. |
| `SMTP_USER` / `SMTP_PASS` | – | SMTP credentials. |
| `SMTP_PASS_B64` | – | Base64 form of `SMTP_PASS`, written by `deploy.ps1`. |
| `MAIL_FROM` | `Haushalt <ADMIN_EMAIL>` | Sender address. |
| `DEPLOY_REVISION` | `dev` | Build revision exposed by `/healthz` for deploy verification. |
| `VAPID_SUBJECT` | `mailto:haushalt-admin@co3d.eu` | VAPID contact. |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | generated | Optional fixed keys. |
| `LOG_MAGIC_LINK` / `EXPOSE_MAGIC_LINK` | on in development | Local magic-link debugging. |

## How it works

- **Authorization:** the browser gets a random token as an `HttpOnly` cookie.
  The database stores only its hash. If the e-mail is whitelisted, a separate
  confirmation code is mailed. Clicking it authorizes the browser token. Full
  flow, schema and security notes: [docs/authorization.md](docs/authorization.md).
- **Shopping list:** active items have checkboxes. Checking an item writes a
  row to `shopping_history` with the local purchase date. Suggestions are
  distinct historical item names ordered by most recent purchase. "Aufräumen"
  removes checked items but keeps history for future analytics.
- **To-dos:** optional due date, completion history and reminder. Each user can
  choose a personal reminder time under `/einstellungen`. The scheduler sends a
  Web Push to that user's subscriptions at their time (or later, if the server
  was offline). Each user is reminded about a To-do at most once.
- **Sessions:** magic-link sessions last one year by default. Users can see and
  revoke their own sessions under `/einstellungen`.
- **Admin:** `/admin/users` edits the whitelist and admin flags; the last admin
  cannot be removed or demoted. `/admin/sessions` lists all active sessions and
  pending login requests and allows approving or deleting them. Removing a user
  revokes their sessions and push subscriptions.

## Tests

```bash
npm test
```

The tests use Node's built-in test runner and a temporary SQLite database. They
cover the seeded admin, magic-link authorization (same and different browser),
generic responses for unknown addresses, admin permissions, list/history
behaviour, per-user reminder scheduling, session management, pending-request
approval, settings and push subscription storage.

## Project layout

```text
src/
  server.js       startup, scheduler, graceful shutdown
  app.js          Express routes, auth/session middleware, APIs
  db.js           SQLite store and queries
  schema.sql      database schema
  auth helpers    in app.js + util.js
  mailer.js       SMTP / magic-link e-mail
  push.js         VAPID keys, Web Push delivery
  reminders.js    due-To-do scheduler
  views.js        server-rendered pages
public/
  app.js, login.js, admin.js, admin-sessions.js, settings.js, notifications.js
  push-client.js  shared push/browser detection for both JS entry points
  styles.css
  sw.js, manifest.webmanifest, icons/
docker-entrypoint.sh   prepare /data and drop to the app user
deploy.ps1             CI publish script for the website host
website.json          host manifest (name, port, domain, runAs, limits)
config.example.json    template for ~/.haushalt/config.json
test/
docs/
```

## Resetting

Stop the app, remove the database (or the whole `data/` directory), and start
again. A fresh database is initialised and the admin is seeded again.

```bash
rm -rf data/
```

## License

MIT — see [LICENSE](LICENSE).
