# Assistant

## Why design for OpenCode Go?

Because it is available: a subscription is already present, so there is no extra
provider to set up or pay for.

## Usage note

**Context:** The Go docs, under "Where can I use it?"
(<https://opencode.ai/docs/console/go/>), say:

> OpenCode Go is designed for OpenCode and other coding agents that produce
> similar types of requests. Traffic is monitored for abuse that degrades the
> experience for other users.
>
> Your client should:
>
> 1. Send typical coding agent traffic
> 2. Identify itself with its own user agent…
> 3. Send a stable session ID in `x-opencode-session`…

This is abuse and overload monitoring, not a restriction on which use cases may
call the API.

this household assistant sends one low-volume, structured request per user action.
It does not crawl, bulk-generate or resell the API, and does not degrade other
users' experience. Structured tool-style requests are normal agent traffic,
and the docs do not exclude non-coding agents.

## Decision

Use `https://opencode.ai/inference/go` as the default base URL and `gpt-6-luna`
as the default model when a real provider is configured. Keep
`ASSISTANT_PROVIDER=mock` as the default for development and tests. The Console
endpoint and direct provider keys remain alternatives. The API key stays on the
server and is never sent to the browser.

## Tool calling

The purchase history used to be pasted into every prompt. It is now fetched by
the model through one read-only tool, `query_shopping_history`, so prompts only
carry the small context (favorites, open entries, open todos) and the history is
only paid for when the request needs it. The optional `name` argument filters
the history for drill-down questions such as "when did I buy X?" or "where did I buy these peas?" can be answered from the same tool result.

All model-facing instructions are English: the system prompt, the organizer
prompt, tool descriptions, tool errors and the context labels. Item names,
to-dos and the user-facing reply stay in the user's language; the organizer
still returns German supermarket section names.

- **At most two model calls.** The first call sends the compact context and the
  tool definitions without `response_format`. If the model answers with the plan
  directly, the request stops there. Only when it returns `tool_calls` does the
  second call run: it appends the tool results, sets
  `response_format: json_object` and omits `tools`.
- **Read-only on purpose.** Write tools would not fit the two-call budget: their
  results would only be visible in the second call, which no longer allows
  tools, and phrases like "the usual" would need a third call. Writes stay on the
  existing plan path with normalize, dedupe, limits and snapshots as undo.
- **One small schema.** Every tool definition costs tokens on every request.
  Favorites and open entries stay inline because there are few of them and
  `normalizePlan` needs the open names anyway.
- **No fallback.** Tools are required. If a gateway or model rejects `tools`
  with a 400, the assistant stops with a clear configuration error that names
  the model and asks for a tool-capable one. It does not silently switch to
  another prompt.

A test against the real gateway is still missing; in particular `tool_choice`
and parallel tool calls should be observed there. See `TODO.md`.

## Diagnostics

Every assistant request carries a `requestId` and logs each model attempt with
its full request and response. Failed requests are retained until an admin
deletes them. See [logging.md](logging.md) for the file layout, event schema,
privacy rules and admin review flow.
