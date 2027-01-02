#!/usr/bin/env node
// Deterministic marker MCP server: tools only, no dependencies, and no knowledge of this product.
// Every tool returns "<serverId>:<marker>" so a result proves which server answered.
// Synthetic data only. Not production code.
import { Buffer } from 'node:buffer';
import http from 'node:http';
import { readFileSync, writeFileSync, existsSync, watchFile, realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath, URL } from 'node:url';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const NAME = /^[A-Za-z0-9_-]{1,64}$/;

// auth: when true, every MCP request needs a bearer token that maps to an account,
// and the extra tool whoami_marker returns "<serverId>:<account>:<marker>".
export function createCore({ serverId = 'marker', stateFile = null, auth = false } = {}) {
  let tools = auth ? ['echo_marker', 'whoami_marker'] : ['echo_marker'];
  const tokens = new Map(); // token -> { account, expiresAt (ms) | null }
  let calls = 0;
  const listeners = new Set();
  const read = () => {
    if (!stateFile || !existsSync(stateFile)) return;
    try {
      const t = JSON.parse(readFileSync(stateFile, 'utf8')).tools;
      if (Array.isArray(t) && t.every((n) => NAME.test(n))) tools = t;
    } catch {
      /* keep the current list on a partial write */
    }
  };
  read();
  const notify = () => {
    for (const l of listeners) l({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
  };
  const describe = (name) => ({
    name,
    description: `Returns "${serverId}:<marker>" for the given marker. Deterministic test fixture.`,
    inputSchema: {
      type: 'object',
      properties: { marker: { type: 'string' } },
      required: ['marker'],
      additionalProperties: false,
    },
  });
  // Returns the account for a bearer token, or null when missing, unknown or expired.
  function accountFor(header, now = Date.now()) {
    const t = tokens.get(String(header ?? '').replace(/^Bearer /i, ''));
    return t && (t.expiresAt === null || t.expiresAt > now) ? t.account : null;
  }
  function handle(msg, ctx = {}) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } };
    }
    const { id, method, params = {} } = msg;
    if (id === undefined || typeof method !== 'string') return null; // notification or client response
    const ok = (result) => ({ jsonrpc: '2.0', id, result });
    const err = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
    switch (method) {
      case 'initialize':
        return ok({
          protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0],
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: 'marker-mcp-fixture', version: '0.1.0' },
        });
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: tools.map(describe) });
      case 'tools/call': {
        calls++; // server-side ground truth for "was a call really made?"
        if (!tools.includes(params.name)) return err(-32602, `Unknown tool: ${params.name}`);
        const marker = params.arguments?.marker;
        if (typeof marker !== 'string') {
          return ok({ content: [{ type: 'text', text: 'marker must be a string' }], isError: true });
        }
        const who = params.name === 'whoami_marker' ? `${ctx.account ?? 'anonymous'}:` : '';
        return ok({ content: [{ type: 'text', text: `${serverId}:${who}${marker}` }], isError: false });
      }
      default:
        return err(-32601, `Method not found: ${method}`);
    }
  }
  return {
    serverId,
    auth,
    accountFor,
    setTokens(next) {
      tokens.clear();
      for (const [token, v] of Object.entries(next))
        tokens.set(token, { account: v.account, expiresAt: v.expiresAt ?? null });
    },
    handle,
    getTools: () => [...tools],
    getCalls: () => calls,
    setTools(next) {
      if (!Array.isArray(next) || !next.every((n) => typeof n === 'string' && NAME.test(n))) {
        throw new Error('tools must be an array of names matching ' + NAME);
      }
      tools = [...new Set(next)];
      if (stateFile) writeFileSync(stateFile, JSON.stringify({ tools }));
      notify();
    },
    reload() {
      const before = JSON.stringify(tools);
      read();
      if (JSON.stringify(tools) !== before) notify();
    },
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

function readJson(req, limit = 1 << 20) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

// Streamable HTTP: POST /mcp answers with JSON; GET /mcp with an SSE Accept header
// opens a stream that carries tools/list_changed notifications.
export function startHttp({ core, port = 8717, host = '0.0.0.0', adminToken = null, allowedOrigins = [] }) {
  const server = http.createServer(async (req, res) => {
    const path = new URL(req.url, 'http://fixture').pathname;
    const send = (code, body, headers = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', ...headers });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    if (req.headers.origin && !allowedOrigins.includes(req.headers.origin)) {
      return send(403, { error: 'origin not allowed' });
    }
    if (path === '/healthz')
      return send(200, { ok: true, serverId: core.serverId, tools: core.getTools(), calls: core.getCalls() });
    if (path === '/admin/tools' && req.method === 'POST') {
      if (!adminToken || req.headers['x-admin-token'] !== adminToken) {
        return send(403, { error: 'admin disabled or wrong token' });
      }
      try {
        core.setTools((await readJson(req)).tools);
        return send(200, { tools: core.getTools() });
      } catch (e) {
        return send(400, { error: String(e.message) });
      }
    }
    if (path === '/admin/tokens' && req.method === 'POST') {
      if (!adminToken || req.headers['x-admin-token'] !== adminToken)
        return send(403, { error: 'admin disabled or wrong token' });
      core.setTokens((await readJson(req)).tokens ?? {});
      return send(200, { ok: true });
    }
    if (path !== '/mcp') return send(404, { error: 'not found' });
    const ctx = {};
    if (core.auth) {
      ctx.account = core.accountFor(req.headers.authorization);
      if (!ctx.account)
        return send(
          401,
          {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32001, message: 'Unauthorized: missing, unknown or expired token' },
          },
          { 'www-authenticate': 'Bearer' },
        );
    }
    if (req.method === 'GET' && (req.headers.accept ?? '').includes('text/event-stream')) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(': open\n\n');
      const off = core.subscribe((m) => res.write(`event: message\ndata: ${JSON.stringify(m)}\n\n`));
      req.on('close', off);
      return;
    }
    if (req.method !== 'POST') return send(405, undefined, { allow: 'GET, POST' });
    let msg;
    try {
      msg = await readJson(req);
    } catch {
      return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
    const out = Array.isArray(msg)
      ? msg.map((m) => core.handle(m, ctx)).filter(Boolean)
      : core.handle(msg, ctx);
    if (out === null || (Array.isArray(out) && !out.length)) {
      res.writeHead(202);
      return res.end();
    }
    send(200, out);
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}

// stdio: one JSON-RPC message per line.
export function startStdio({ core, input = process.stdin, output = process.stdout }) {
  const write = (m) => output.write(JSON.stringify(m) + '\n');
  core.subscribe(write);
  createInterface({ input }).on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
    const out = core.handle(msg);
    if (out) write(out);
  });
}

const invoked = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const stateFile = process.env.MARKER_STATE_FILE || null;
  const core = createCore({
    serverId: process.env.MARKER_SERVER_ID ?? 'marker',
    stateFile,
    auth: process.env.MARKER_AUTH === '1',
  });
  if (process.argv.includes('--stdio')) {
    // Records which environment variable NAMES (never values) a harness hands to a stdio server.
    if (process.env.MARKER_ENV_DUMP)
      writeFileSync(process.env.MARKER_ENV_DUMP, JSON.stringify(Object.keys(process.env).sort()));
    startStdio({ core });
    if (stateFile) watchFile(stateFile, { interval: 250 }, () => core.reload());
    process.stdin.on('end', () => process.exit(0));
  } else {
    const port = Number(process.env.PORT ?? 8717);
    const server = await startHttp({
      core,
      port,
      adminToken: process.env.MARKER_ADMIN_TOKEN || null,
      allowedOrigins: (process.env.MARKER_ALLOWED_ORIGINS ?? '').split(',').filter(Boolean),
    });
    console.error(`marker-mcp ${core.serverId} listening on ${server.address().port}`);
  }
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0));
}
