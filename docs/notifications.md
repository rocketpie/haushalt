# Notifications

## Short answer: does it work out of the box?

**For Web Push, yes — no external app registration is required.** The app
generates its own VAPID key pair and stores it in SQLite (`meta` table). That key
pair is what identifies this server to the browser push services. You do **not**
need a Firebase project, a Google Cloud account, an Apple Developer account, or
an account with Mozilla.

What is required in practice:

1. **HTTPS on the public hostname.** For example `https://haushalt.example.com`.
   Push APIs and service workers are not available on plain HTTP (except
   `localhost` during development).
2. **A service worker** at the site root. This repository ships `public/sw.js`.
3. **A user gesture for the permission prompt.** Browsers no longer allow an
   automatic permission dialog on page load. Haushalt therefore shows a small
   dialog after login ("Benachrichtigungen aktivieren?") whose button calls
   `Notification.requestPermission()`.
4. **iOS/iPadOS 16.4 or newer**, and the site must be added to the Home Screen
   (`Teilen → Zum Home-Bildschirm`). Safari in a normal tab cannot receive Web
   Push. Android Chrome/Edge/Firefox and desktop browsers work directly.

E-mail delivery is separate from push: magic links need an SMTP account
(`SMTP_HOST`, `SMTP_USER`, …). That is the only "registration" of any kind.

## How the subscription is created

```mermaid
sequenceDiagram
    participant U as User
    participant P as Page / app.js
    participant SW as Service Worker
    participant B as Browser push service
    participant S as Haushalt server
    participant D as SQLite

    U->>P: clicks "Erlauben"
    P->>P: Notification.requestPermission()
    P->>SW: register /sw.js
    P->>S: GET /api/push/config
    S-->>P: VAPID public key
    P->>B: pushManager.subscribe(public key)
    B-->>P: endpoint + p256dh/auth keys
    P->>S: POST /api/push/subscribe
    S->>D: upsert push_subscriptions (per user)
```

- The VAPID **private** key never leaves the server. It is generated on first
  start and stored in SQLite. Back up the database; if the key pair is replaced,
  existing subscriptions must be renewed on each device.
- The subscription endpoint is a capability URL. It is stored in SQLite and
  treated as a secret.
- On every login the app re-synchronises an existing subscription with the
  server. When a push service reports `404`/`410`, the expired subscription is
  deleted.
- "Test senden" in the "Mitteilungen" section of the settings page sends a
  notification to the current user.

The "Mitteilungen" section on `/einstellungen` is the interactive counterpart to
this document: it detects the device state, shows only the next relevant step and
hides the test button until this device actually has an active subscription.

## Troubleshooting section

The "Mitteilungen" section on `/einstellungen` (linked from the main navigation
via the settings gear) turns the detections below into a single next step and is
the place to send a test notification:

- It distinguishes "normal browser tab", "installed web app", "blocked",
  "permission granted but no subscription", "wrong browser on iOS" and
  "push unsupported".
- The "Test senden" button is only shown when this device has an active
  subscription, so it cannot promise something the device cannot do.
- A reset button removes the device subscription locally and on the server.
- Technical details list the push service host and the number of subscriptions
  stored for the account. The full endpoint (a capability URL) is never sent to
  the browser page; `/api/push/status` only returns its host.
- The page re-checks the state when it becomes visible again, so returning from
  the iOS Settings app or from "Add to Home Screen" updates the UI.

## Registration requests

When an unknown address requests a login, the app creates an open registration
request for 24 hours and sends one push to every admin:

- title "Haushalt · Neue Registrierung",
- link to `/admin/sessions`,
- stable tag per address, so a retry replaces the notification instead of
  stacking another one.

The push is only sent for the first open request of an address. Approving the
request in `/admin/sessions` creates the user and authorizes the waiting
browsers; see [authorization.md](authorization.md).

## Reminder semantics

The server checks once per minute. A To-do produces a reminder for each
household member when:

- it is not completed,
- it has a due date,
- the due date is today and the local time is at or after that member's reminder
  time (configured under `/einstellungen`, default `REMINDER_HOUR`, `08:00`),
  **or** the due date is already in the past (for example after a server
  restart),
- that member has not been reminded about it before (`todo_reminders`).

Before sending, the server atomically claims the reminder per user
(`INSERT OR IGNORE`). This prevents duplicate notifications if the scheduler
overlaps or the process restarts, while still allowing other household members
to receive the reminder later at their own time. Notifications go to the push
subscriptions belonging to that member. The payload contains a title, body, URL
and a stable tag (`todo-<id>`).

The household time zone is configured with `HOUSEHOLD_TIMEZONE`
(default `Europe/Berlin`). Due dates are stored as plain `YYYY-MM-DD` values, so
they do not shift with time zone conversions.

## Browser/OS limitations

- Delivery is handled by the browser vendor's push service. If the browser is
  closed or the device is offline, delivery may be delayed until the push
  service can wake the service worker.
- Desktop browsers generally need to be running; some operating systems require
  the browser or installed PWA to be allowed to run in the background.
- On iOS, push only works after adding the site to the Home Screen. Check the
  device's notification settings if the prompt never appears.
- Private/incognito windows may not support persistent push subscriptions.
- Notification permission is per browser and per origin. `haushalt.example.com`
  and `www.haushalt.example.com` are different origins; use one canonical
  hostname.
- Some corporate networks block the browser push endpoints. This is outside the
  app's control.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| No permission dialog | Is the site on HTTPS? Was the button clicked (user gesture)? Is a previous denial stored in the browser's site settings? |
| Dialog never appears on iPhone | Add the site to the Home Screen, open it from there, iOS 16.4+. |
| "Noch nicht aktiviert" after allowing | Check the browser console for a service worker or VAPID error. Reload and press "Benachrichtigungen aktivieren" again. |
| Test notification not shown | Check OS/browser notification settings, Focus/Do Not Disturb, and whether the browser is allowed in the background. |
| Reminder did not fire | Is the To-do due today, after your reminder time in `/einstellungen`, not completed, and not previously reminded? Check server logs for `[reminder]`. |
| Push broke after moving the database | The VAPID keys are stored in SQLite; keep the same database or re-subscribe devices. |
| E-mail link missing | Configure SMTP. In development the link is printed to the console and shown in the UI. |

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `VAPID_SUBJECT` | `mailto:<ADMIN_EMAIL>` | Contact URI sent to push services. |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | generated | Optional externally supplied key pair. |
| `HOUSEHOLD_TIMEZONE` | `Europe/Berlin` | Time zone for due dates and reminder hour. |
| `REMINDER_HOUR` | `8` | Default local hour; each user can override it in `/einstellungen`. |
