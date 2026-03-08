#!/usr/bin/env node
import { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';

import { loginOpenAICodex, refreshOpenAICodexToken } from '@mariozechner/pi-ai/dist/utils/oauth/index.js';

const DEFAULT_CREDS_SERVICE = 'openai-codex.oauth-broker/creds';
const DEFAULT_SECRET_SERVICE = 'openai-codex.oauth-broker/secret';

function kcGet(service) {
  return execFileSync('security', ['find-generic-password', '-s', service, '-w'], { encoding: 'utf8' }).trim();
}

function kcSet(service, value) {
  execFileSync('security', ['add-generic-password', '-s', service, '-w', value, '-U']);
}

function openBrowser(url) {
  try {
    execFileSync('open', [url], { stdio: 'ignore' });
  } catch {
    // ignore
  }
}

function nowMs() { return Date.now(); }

async function loadCreds(credsService) {
  const raw = kcGet(credsService);
  const json = JSON.parse(raw);
  if (!json.refresh || !json.access || !json.expires || !json.accountId) {
    throw new Error('Keychain creds missing fields (expected access/refresh/expires/accountId)');
  }
  return json;
}

async function ensureFreshCreds(credsService, nearExpiryMs = 2 * 60 * 1000) {
  let creds = await loadCreds(credsService);
  if (typeof creds.expires === 'number' && nowMs() < creds.expires - nearExpiryMs) return creds;

  const refreshed = await refreshOpenAICodexToken(creds.refresh);
  creds = refreshed;
  kcSet(credsService, JSON.stringify(creds));
  return creds;
}

function sanitizeHeaders(inHeaders) {
  const out = {};
  for (const [k, v] of Object.entries(inHeaders)) {
    if (v == null) continue;
    const key = k.toLowerCase();
    if (key === 'host') continue;
    if (key === 'authorization') continue;
    if (key === 'content-length') continue;
    out[k] = v;
  }
  return out;
}

async function main() {
  const program = new Command();
  program.name('codex-oauth-broker');

  program
    .command('login')
    .description('Start browser OAuth flow for OpenAI Codex and store creds in Keychain')
    .option('--creds-service <name>', 'Keychain service name for credentials', DEFAULT_CREDS_SERVICE)
    .action(async (opts) => {
      const creds = await loginOpenAICodex({
        onAuth: ({ url }) => {
          console.log('Open this URL to authenticate:\n');
          console.log(url + '\n');
          openBrowser(url);
        }
      });
      kcSet(opts.credsService, JSON.stringify(creds));
      console.log(`Saved credentials to Keychain service: ${opts.credsService}`);
    });

  program
    .command('secret:init')
    .description('Generate and store a local shared secret (for X-Local-Auth header) in Keychain')
    .option('--secret-service <name>', 'Keychain service name for the shared secret', DEFAULT_SECRET_SERVICE)
    .action(async (opts) => {
      const secret = randomBytes(32).toString('hex');
      kcSet(opts.secretService, secret);
      console.log(`Saved shared secret to Keychain service: ${opts.secretService}`);
      console.log('Use this secret in callers as header: X-Local-Auth: <secret>');
    });

  program
    .command('serve')
    .description('Run localhost proxy that injects OAuth access tokens and forwards to OpenAI')
    .option('--listen <addr>', 'Listen address', '127.0.0.1')
    .option('--port <port>', 'Listen port', '31415')
    .option('--upstream <url>', 'Upstream base URL', 'https://api.openai.com')
    .option('--creds-service <name>', 'Keychain service name for credentials', DEFAULT_CREDS_SERVICE)
    .option('--secret-service <name>', 'Keychain service name for shared secret', DEFAULT_SECRET_SERVICE)
    .option('--no-require-auth', 'Disable X-Local-Auth requirement (NOT recommended)')
    .action(async (opts) => {
      const listenPort = Number(opts.port);
      const upstream = new URL(opts.upstream);
      const requireAuth = opts.requireAuth !== false;

      const sharedSecret = requireAuth ? kcGet(opts.secretService) : null;

      const server = createServer(async (req, res) => {
        try {
          if (!req.url) {
            res.statusCode = 400; res.end('Missing url');
            return;
          }

          if (requireAuth) {
            const got = req.headers['x-local-auth'];
            if (!got || String(got) !== sharedSecret) {
              res.statusCode = 401; res.end('Unauthorized');
              return;
            }
          }

          if (req.url === '/healthz') {
            res.statusCode = 200;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ ok: true }));
            return;
          }

          const creds = await ensureFreshCreds(opts.credsService);

          const target = new URL(req.url, upstream);

          const headers = sanitizeHeaders(req.headers);
          headers['authorization'] = `Bearer ${creds.access}`;

          const method = req.method || 'GET';
          const body = (method === 'GET' || method === 'HEAD') ? undefined : req;

          const upstreamRes = await fetch(target, {
            method,
            headers,
            body,
            redirect: 'manual'
          });

          res.statusCode = upstreamRes.status;
          upstreamRes.headers.forEach((v, k) => {
            if (k.toLowerCase() === 'transfer-encoding') return;
            res.setHeader(k, v);
          });

          const buf = Buffer.from(await upstreamRes.arrayBuffer());
          res.end(buf);
        } catch (e) {
          res.statusCode = 500;
          res.setHeader('content-type', 'text/plain');
          res.end(String(e?.stack || e));
        }
      });

      server.listen(listenPort, opts.listen, () => {
        console.log(`codex-oauth-broker listening on http://${opts.listen}:${listenPort}`);
        console.log(`forwarding to ${upstream.toString().replace(/\/$/, '')}`);
      });
    });

  await program.parseAsync(process.argv);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
