/**
 * How long a CLI keeps a call of a connector's tool open. The gateway ends every call itself, and may
 * wait for a person first: by default an hour. A CLI that gives up before leaves a question behind that
 * nobody can answer any more. This is the longest life of a machine by default, so the CLI is never the first.
 */
export const CONNECTOR_CALL_LIMIT_SECONDS = 604_800;
