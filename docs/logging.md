# Logging, feedback and issue review

## Why

Household problems are hard to reproduce after the fact: a model returns odd
JSON, a gateway rejects a parameter, or a tool call fails in a way that is gone
once the request returns. The log keeps the full request and response so an
admin can understand a bug report without asking the user to repeat it.

Logs deliberately live outside the database and outside backups. They are
diagnostic data, not household state.

## Files

All paths are below `DATA_DIR/log/` and are never served by Express static
handling. Directories are created with mode `0700`, files with `0600`.

```
log/rolling/<YYYY-MM-DD>/events.jsonl   automatic, removed after 7 days
log/rolling/<YYYY-MM-DD>/<id>.png       automatic, removed with its day
log/manual/<id>.jsonl                   kept until an admin deletes it
log/manual/<id>.png                     deleted with its entry
```

`<id>` is either a feedback id or the `requestId` of a failed assistant
request. Rolling days are UTC dates derived from `created_at`.

## Event schema

Every JSONL line is one event:

| field | meaning |
| --- | --- |
| `id` | unique event id |
| `created_at` | ISO timestamp |
| `level` | `info`, `warn` or `error` |
| `kind` | `server_log`, `assistant`, `assistant_error` or `feedback` |
| `retention` | `auto` (rolling) or `manual` |
| `request_id` | correlation id for assistant requests and feedback |
| `email` | acting user, if known |
| `route` | API route that produced the event |
| `event` | stable event name, e.g. `assistant.chat_attempt` |
| `message` | short human-readable summary |
| `data` | full structured payload |
| `screenshot` | optional screenshot reference |
| `truncated` | present when the event was shortened |

An event is capped at roughly 1 MB. Oversized entries keep a redacted preview
and a `truncated` marker instead of silently disappearing.

## Retention

The hourly cleanup in `src/server.js` calls both the database cleanup and
`logStore.cleanup()`. Rolling day directories older than 7 days are removed
as a whole, including any screenshots in them. Manual entries are never
removed by cleanup; only `DELETE /api/admin/issues/:id` removes them.

## Request correlation

`POST /api/assistant` and `POST /api/shopping/prepare/apply` always create a
`requestId`. It is returned in the `X-Request-Id` header and in the JSON body,
including error responses and rate limits. The feedback form reads the last
failed request id from `sessionStorage` and offers it as an optional field.

## Assistant buffering

The assistant makes up to two model calls. Logging them immediately would leave
a misleading trail when the first call succeeds and the second one or the
database write fails. Therefore:

- `assistant.request_started` is written to rolling immediately, so a process
  crash still leaves a trace of the request.
- All other events are buffered until the request finishes.
- A fully successful request writes its buffer to rolling.
- Any failure (HTTP error, timeout, rejected tools, parse error, unknown tool,
  invalid arguments, apply failure) writes the whole buffer to
  `manual/<requestId>.jsonl` and adds `assistant.request_failed`. This keeps a
  successful first model call available when only the second call failed.

Each model attempt is stored as `assistant.chat_attempt` with the phase, attempt
number, model, URL host, redacted headers, full request body, HTTP status,
response headers and body, duration and parsed tool calls. The body is read as
text before JSON parsing so invalid JSON is preserved. Retries add an
`assistant.retry` event with the reason.

Tool calls are stored as `assistant.tool_call` or `assistant.tool_error` with
the raw and parsed arguments, result, duration and error. Parse failures store
the raw model text.

## Privacy

The log is for debugging, not for secret discovery. These values are redacted
on write:

- `Authorization`, `Proxy-Authorization`, `X-API-Key`/`api-key` headers
- cookies and `Set-Cookie`
- magic-link tokens in URLs (`/auth/confirm?c=…`, `token=`, `code=`, `key=`)

Prompts, item names, to-dos and model responses stay complete. There is no
proactive secret scanning: a user could still paste a secret into a prompt, and
the log would contain it. The admin-only access and retention limits are the
protection for that case.

Logging failures must never fail a request. Every file operation falls back to
the console and is otherwise ignored.

## Feedback

Logged-in users get a `?!` button in the header on every page. It opens a modal
for the description, an optional PNG/JPEG/WebP screenshot (max 5 MB), the
current path and an optional request id.

- `POST /api/feedback` requires API auth and is rate limited.
- `PUT /api/feedback/:id/screenshot` requires API auth and validates the image
  by magic bytes, not by the supplied content type.
- If a request id is supplied, matching rolling events are copied into the new
  manual entry before the 7-day cleanup can remove them.

## Admin review

`/admin/issues` is available to admins only and has two tabs:

- **Zur Prüfung**: manual entries, newest first, with pretty JSON and the
  screenshot. Entries can be deleted here.
- **Rolling (7 Tage)**: read-only rolling events for the last 7 days.

Screenshots are served only through the authenticated admin route
`GET /api/admin/issues/:id/screenshot`, never as a static file.
