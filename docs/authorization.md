# Authorization

Haushalt uses passwordless e-mail login with a whitelist. There are no user
passwords and no third-party identity provider. The SQLite database is the
source of truth for the whitelist, login tokens and sessions.

## Actors and data

| Data | Table | Purpose |
| --- | --- | --- |
| Whitelist / users | `users` | Every e-mail address that may log in. `is_admin` marks admins. |
| Browser token | `login_tokens` | One random token per login attempt. Only a SHA-256 hash is stored. |
| Confirmation code | `login_confirmations` | One-time code sent by e-mail, linked to a browser token. Only a hash is stored. |
| Push subscriptions | `push_subscriptions` | Browser push endpoints belonging to a user. |

When the database file is created for the first time, the schema is initialised
and exactly one address is inserted:

```text
haushalt-admin@co3d.eu   is_admin = 1
```

This seeding only happens for a genuinely new database. Deleting the only admin
later is prevented while at least one admin remains, and an existing database is
never re-seeded automatically.

## Flow

```mermaid
sequenceDiagram
    participant B as Browser
    participant S as Server
    participant D as SQLite
    participant M as E-mail / SMTP

    B->>S: POST /api/auth/request { email }
    S->>D: create random token, store SHA-256(token)
    S-->>B: Set-Cookie: haushalt_session=token (HttpOnly)
    alt e-mail is on the whitelist
        S->>D: create confirmation code linked to token
        S->>M: send link /auth/confirm?c=<code>
    else not on the whitelist
        Note over S: generic response, no link is sent
    end
    M-->>B: user opens confirmation link
    B->>S: GET /auth/confirm?c=<code>
    S->>D: mark code used, set token status=authorized
    alt request has the matching browser cookie
        S-->>B: Set-Cookie (session lifetime) + redirect to /
    else link was opened in another browser
        S-->>B: "confirmed" page
        Note over B: the browser that requested the link<br/>is authorized and can log in
    end
```

### 1. Request a login link

`POST /api/auth/request` accepts JSON `{ "email": "..." }`.

1. The e-mail address is normalised (trimmed, lower-cased) and validated.
2. A 256-bit random token is generated. **The raw token is sent to the browser
   as an `HttpOnly` cookie** named `haushalt_session`; the database stores only
   `sha256(token)` in `login_tokens.token_hash`.
3. The token starts with status `pending` and expires after
   `LOGIN_TTL_MINUTES` (default: 15 minutes).
4. If the address exists in `users`, a second 256-bit random confirmation code
   is generated. Its hash is stored in `login_confirmations`, linked to the
   browser token. An e-mail with this link is sent:

   ```text
   https://haushalt.co3d.eu/auth/confirm?c=<confirmation-code>
   ```

   The link contains only the confirmation code, **not** the browser token.
5. If the address is not on the whitelist, the endpoint still returns HTTP 200
   with the same generic message, but no e-mail is sent. This avoids turning the
   login form into an e-mail enumeration oracle.

The response never contains the raw session token. It is only available to the
browser through `Set-Cookie`. The pending token is also visible as a
`pending` status via `GET /api/auth/status`, which the login page polls.

### 2. Confirm the link

`GET /auth/confirm?c=<code>` hashes the code and looks up the confirmation and
its browser token.

- The confirmation must not be expired and its browser token must still be
  valid.
- The e-mail address is looked up again. A user removed from the whitelist
  between request and confirmation cannot log in.
- The confirmation is marked as used and the linked token is changed from
  `pending` to `authorized`. Its expiry is extended to `SESSION_DAYS`
  (default: 365 days).
- **If the request carries the matching browser token cookie**, the cookie is
  refreshed and the browser is redirected to `/?welcome=1`.
- **If the link is opened in another browser** (common with desktop e-mail
  clients or in-app browsers), the token belonging to the original browser is
  still authorized, but the other browser does not receive that session. It
  shows a "confirmed" page. The original browser's login page polls
  `/api/auth/status` and redirects automatically. If the original tab was
  closed, the original browser's cookie remains valid for its session lifetime.

This is why the flow is described as "the token handed to the browser is
authorized": the e-mail link is a confirmation for the browser token, not a
standalone replacement login token.

### 3. Reuse and e-mail scanners

The first confirmation marks the code as used. Because the browser token is
authorized at the same time, a second click from the *same browser* is still
accepted and redirects to the app. A different browser gets a clear "link
already used" page.

This also protects against link prefetching by mail security scanners: a scanner
may consume the confirmation code, but it does not hold the browser cookie.
The requesting browser's token is authorized and the user is logged in anyway.

### 4. Sessions and logout

- The session cookie is `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure`
  whenever production/HTTPS is configured.
- Every authenticated request loads the token by hash and joins it against
  `users`. Removing an address from the whitelist therefore invalidates its
  sessions immediately.
- `POST /logout` (form) or `POST /api/auth/logout` deletes the token row and
  clears the cookie.
- Expired tokens are removed lazily on login requests and hourly by the server.

## Admin and whitelist management

`/admin/users` is available only to users whose current session resolves to a
user with `is_admin = 1`. The page loads its data from:

| Method | Route | Effect |
| --- | --- | --- |
| `GET` | `/api/admin/users` | List whitelist entries. |
| `POST` | `/api/admin/users` | Add `{ email, is_admin }`. |
| `PATCH` | `/api/admin/users/:id` | Change `{ is_admin }`. |
| `DELETE` | `/api/admin/users/:id` | Remove a whitelist entry. |

Admins cannot demote or delete the last remaining admin. Removing a user also
deletes that user's login tokens, settings, reminder claims and push
subscriptions, so access ends immediately.

### Sessions and pending requests

Every user can review and revoke their own sessions under `/einstellungen`:

| Method | Route | Effect |
| --- | --- | --- |
| `GET` | `/api/sessions` | List the caller's active sessions plus the current session id. |
| `DELETE` | `/api/sessions/:id` | Revoke one of the caller's sessions. |

Admins additionally get `/admin/sessions`:

| Method | Route | Effect |
| --- | --- | --- |
| `GET` | `/api/admin/sessions` | List all active sessions and open login requests. |
| `POST` | `/api/admin/sessions/:id/approve` | Authorize a pending request without the e-mail link. |
| `DELETE` | `/api/admin/sessions/:id` | Revoke a session or discard a pending request. |

The login page polls `/api/auth/status`, so a browser whose request was approved
by an admin is logged in without reloading manually.

## Security properties and limits

- Confirmation codes and browser tokens are independent 256-bit random values.
  Only hashes are stored in SQLite.
- Login links expire after 15 minutes by default and are single-use.
- Requests are rate-limited per IP and per e-mail/IP pair.
- State-changing requests are checked against `Origin` / `Sec-Fetch-Site`; the
  cookie is `SameSite=Lax`.
- Pages are served with a restrictive Content Security Policy and no-store
  caching.
- Like every magic-link system, access depends on the security of the e-mail
  account. Anyone who can read the mailbox can request a link. Configure SMTP
  with a reputable provider and keep the SQLite file private.
- The in-memory rate limiter is per process. Running multiple app instances
  against the same database would need a shared limiter.

## Relevant configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `ADMIN_EMAIL` | `haushalt-admin@co3d.eu` | Seeded only when the database is new. |
| `LOGIN_TTL_MINUTES` | `15` | Lifetime of a pending login/confirmation. |
| `SESSION_DAYS` | `365` | Lifetime of an authorized session (up to one year). |
| `BASE_URL` | request origin | Origin used in e-mail links. Set to `https://haushalt.co3d.eu` in production. |
| `SMTP_*`, `MAIL_FROM` | – | E-mail delivery. Without SMTP, development prints the link instead. |
| `EXPOSE_MAGIC_LINK` / `LOG_MAGIC_LINK` | on in development | Makes local testing possible without a mailbox. Never enable in production. |
