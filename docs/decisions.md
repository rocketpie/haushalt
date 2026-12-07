# Decisions

Short architecture decisions for Haushalt. Newest first.

## 2026-12-06 — Assistant inference: OpenCode Go is the default

**Status:** accepted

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

The project reads that as abuse/overload monitoring: prevent traffic that
degrades the service for other users. It is not read as a prohibition on
non-coding clients. A household assistant sends one low-volume, structured
request per user action; it does not crawl, bulk-generate, or resell the API,
and does not degrade other users' experience. Tool-style structured requests
are also normal coding-agent traffic. The docs do not explicitly forbid
non-coding apps.

**Decision:** Use `https://opencode.ai/inference/go` as the default base URL and
`gpt-6-luna` as the default model when a real provider is configured. Keep
`ASSISTANT_PROVIDER=mock` as the default for development and tests. Keep the
Console endpoint and direct provider keys as alternatives. The API key stays on
the server and is never sent to the browser.
