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


