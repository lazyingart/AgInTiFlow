import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { connectPersonalApi } from '../src/personal-api.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const gatewayDir = process.env.AGINTI_ASK_GATEWAY_DIR || [
  '../../AgInTiAsk/gateway', '../../../AgInTiAsk/gateway',
].map(relative => path.resolve(here, relative)).find(dir => existsSync(path.join(dir, 'gateway.py')));
const options = {
  timeout: 15000,
  skip: !gatewayDir && 'Set AGINTI_ASK_GATEWAY_DIR to the AgInTiAsk Python gateway checkout',
};
const origins = {
  codex: 'https://codex-temp-api.lazying.art',
  claude: 'https://claude-temp-api.lazying.art',
};

// Start the real auth, HTTP handler and SQLite ledger. Only the provider is a
// stub. The paid-capable transport is the same Unix socket type as production.
const pythonFixture = `
import json, os, sys, threading
from contextlib import ExitStack
from pathlib import Path

sys.path.insert(0, sys.argv[1])
import access, gateway, ledger

root = Path(sys.argv[2])
os.umask(0o077)
calls = root / "provider-calls"
calls.write_text("")
def provider(text, request_id, output_limit=128):
    with calls.open("a") as f:
        f.write(request_id + "\\n")
    return 200, {
        "model": gateway.MODELS["codex"][0], "status": "completed",
        "usage": {"input_tokens": 4, "output_tokens": 2},
        "output": [{"type": "message", "role": "assistant",
                    "content": [{"type": "output_text", "text": "fixture reply"}]}],
    }

with ExitStack() as stack:
    addresses = {}
    for route in ("codex", "claude"):
        access.manage("issue", route, "test", root / "config", root / "delivery")
        app = gateway.App(route, root / "config", ledger.Ledger(root / "usage.sqlite") if route == "codex" else None,
                          provider=provider)
        tcp = stack.enter_context(gateway.server(app, ("127.0.0.1", 0)))
        addresses[route] = tcp.server_address[1]
        threading.Thread(target=tcp.serve_forever, daemon=True).start()
        if route == "codex":
            unix = stack.enter_context(gateway.server(app, str(root / "owner.sock"), owner=True))
            threading.Thread(target=unix.serve_forever, daemon=True).start()
    print(json.dumps(addresses), flush=True)
    sys.stdin.read()
`;

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'aginti-personal-gateway-'));
  const child = spawn('python3', ['-IB', '-u', '-c', pythonFixture, gatewayDir, root], {
    stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH }, cwd: root,
  });
  const exit = new Promise(resolve => child.once('close', resolve));
  t.after(async () => {
    child.stdin.end();
    child.kill();
    await exit;
    await rm(root, { recursive: true, force: true });
  });
  let diagnostics = '';
  child.stderr.on('data', data => { diagnostics += data.toString(); });
  const lines = createInterface({ input: child.stdout });
  const addresses = await new Promise((resolve, reject) => {
    child.once('error', reject);
    lines.once('line', line => resolve(JSON.parse(line)));
    child.once('close', () => reject(new Error('Gateway fixture closed: ' + diagnostics)));
  });
  const keys = {};
  for (const route of Object.keys(origins)) {
    keys[route] = (await readFile(path.join(root, 'delivery', route + '.test.key'), 'utf8')).trim();
  }

  return {
    keys,
    calls: async () => (await readFile(path.join(root, 'provider-calls'), 'utf8')).split('\n').filter(Boolean),
    transport(route, owner = false) {
      const traffic = [];
      // Only the socket address is substituted. The adapter must form the
      // canonical URL, auth and body itself. No DNS lookup or TLS egress occurs.
      async function fetchImpl(input, init) {
        const request = new Request(input, init);
        const url = new URL(request.url);
        assert.equal(url.origin, origins[route]);
        assert.equal(request.redirect, 'error');
        assert.equal(request.credentials, 'omit');
        const body = request.body === null ? null : await request.text();
        const headers = Object.fromEntries(request.headers);
        headers.host = url.host;
        if (body !== null) headers['content-length'] = Buffer.byteLength(body);
        const entry = {
          path: url.pathname + url.search, method: request.method,
          bearer: headers.authorization === 'Bearer ' + keys[route],
          extraKey: request.headers.has('x-api-key'),
          contentType: request.headers.get('content-type'),
          id: request.headers.get('idempotency-key'), body,
        };
        traffic.push(entry);
        return new Promise((resolve, reject) => {
          const target = owner ? { socketPath: path.join(root, 'owner.sock') }
            : { hostname: '127.0.0.1', port: addresses[route] };
          const req = http.request({ ...target, agent: false, path: entry.path,
            method: request.method, headers, signal: request.signal }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('error', reject);
            res.on('end', () => resolve(new Response(Buffer.concat(chunks), {
              status: res.statusCode, headers: res.headers,
            })));
          });
          req.on('error', reject);
          req.end(body);
        });
      }
      return { fetchImpl, traffic };
    },
  };
}

for (const [route, family, model, reason] of [
  ['codex', 'codex', 'gpt-5.3-codex', 'downstream_eligibility_hold'],
  ['claude', 'claude', 'claude-opus-5-5', 'provider_eligibility_hold'],
]) {
  test('personal API discovers the held ' + route + ' gateway without submitting', options, async t => {
    const gateway = await fixture(t);
    const wire = gateway.transport(route);
    const connection = await connectPersonalApi({ family, baseURL: origins[route],
      apiKey: gateway.keys[route], fetchImpl: wire.fetchImpl });
    const found = await connection.discover();
    assert.deepEqual(found.models, [model]);
    assert.equal(found.status, 'hold');
    assert.equal(found.reason, reason);
    await assert.rejects(() => connection.send(model, 'fixture prompt'));
    assert.ok(wire.traffic.length > 0);
    for (const request of wire.traffic) {
      assert.equal(request.method, 'GET');
      assert.equal(request.path, '/healthz');
      assert.ok(request.bearer);
      assert.equal(request.extraKey, false);
      assert.equal(request.body, null);
    }
    assert.deepEqual(await gateway.calls(), []);
  });
}

test('both temp usage reports work over the native public handlers without submitting a prompt', options, async t => {
  const gateway = await fixture(t);
  for (const family of ['codex', 'claude']) {
    const wire = gateway.transport(family);
    const connection = connectPersonalApi({ family, baseURL: origins[family], apiKey: gateway.keys[family], fetchImpl: wire.fetchImpl });
    const snapshot = await connection.status();
    assert.equal(snapshot.status, 'hold');
    if (family === 'claude') assert.equal(snapshot.allowance, null);
    else {
      assert.ok(snapshot.allowance.daily.limit > 0);
      assert.deepEqual(snapshot.allowance.daily, { limit: snapshot.allowance.daily.limit, spent: 0,
        reserved: 0, remaining: snapshot.allowance.daily.limit });
    }
    assert.deepEqual(wire.traffic.map(r => [r.method, r.path, r.bearer, r.body]), [['GET', '/v1/usage', true, null]]);
  }
  assert.deepEqual(await gateway.calls(), []);
});

test('personal Codex owner transport sends the fixed wire format and blocks duplicate dispatch', options, async t => {
  const gateway = await fixture(t);
  const wire = gateway.transport('codex', true);
  const model = 'gpt-5.3-codex';
  const connection = await connectPersonalApi({ family: 'codex', baseURL: origins.codex,
    apiKey: gateway.keys.codex, fetchImpl: wire.fetchImpl });
  const found = await connection.discover();
  assert.equal(found.status, 'ready');
  assert.deepEqual(found.models, [model]);
  assert.equal(await connection.send(model, 'fixture prompt'), 'fixture reply');
  const posts = wire.traffic.filter(r => r.method === 'POST');
  assert.equal(posts.length, 1);
  const [post] = posts;
  assert.equal(post.path, '/v1/responses');
  assert.ok(post.bearer);
  assert.equal(post.extraKey, false);
  assert.equal(post.contentType, 'application/json');
  assert.match(post.id, /^[0-9a-f]{32}$/);
  assert.deepEqual(JSON.parse(post.body), { model, input: 'fixture prompt' });
  assert.deepEqual(await gateway.calls(), [post.id]);

  const duplicate = await wire.fetchImpl(origins.codex + post.path, {
    method: 'POST', body: post.body, redirect: 'error', credentials: 'omit', headers: {
      authorization: 'Bearer ' + gateway.keys.codex, 'content-type': post.contentType, 'idempotency-key': post.id,
    },
  });
  assert.equal(duplicate.status, 409);
  assert.deepEqual(await duplicate.json(), { error: 'already_submitted' });
  assert.deepEqual(await gateway.calls(), [post.id]);
});

test('personal Codex does not resubmit after the gateway accepted a call and its reply was lost', options, async t => {
  const gateway = await fixture(t);
  const wire = gateway.transport('codex', true);
  const connection = await connectPersonalApi({ family: 'codex', baseURL: origins.codex,
    apiKey: gateway.keys.codex, fetchImpl: async (url, init) => {
      const result = await wire.fetchImpl(url, init);
      if (wire.traffic.at(-1).method === 'POST') {
        assert.equal(result.status, 200);
        throw new TypeError('Fixture discarded the reply');
      }
      return result;
    } });
  await connection.discover();
  await assert.rejects(() => connection.send('gpt-5.3-codex', 'one fixture submission'));
  const posts = wire.traffic.filter(r => r.method === 'POST');
  assert.equal(posts.length, 1);
  assert.deepEqual(await gateway.calls(), [posts[0].id]);
});
