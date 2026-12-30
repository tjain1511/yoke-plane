# 0010 · Server-sent events for browser streams

**Status:** accepted · 2026-12-29

**Context.** The dashboard needs a live, resumable, ordered stream of session events. Commands from the browser (send, approve, interrupt) are ordinary authorised requests.

**Decision.** `GET …/sessions/:id/events` is a server-sent event stream. Each event's ID is the session-level sequence number, so the browser's built-in `Last-Event-ID` resumes exactly. The stream opens with a snapshot. Browser-to-server actions use normal HTTP requests with idempotency keys.

**Alternatives.** WebSocket: needed for the runtime, where both sides push; for the browser it adds a second auth and reconnect path for no gain. Polling: simple, but poor for token streaming.

**Consequences.** Works through ordinary proxies with cookie authentication and automatic reconnect. One stream per open session view; a multiplexed stream can be added if the session list needs live status at scale.
