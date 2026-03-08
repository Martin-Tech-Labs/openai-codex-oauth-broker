# openai-codex-oauth-broker

Local localhost-only OAuth broker/proxy for **OpenAI Codex OAuth** (same flow OpenClaw uses).

## Why
OpenClaw (and similar tools) store Codex OAuth refresh credentials on disk (e.g. `auth-profiles`).
This broker lets you keep those credentials in **macOS Keychain** instead, and only expose a localhost-only API to OpenClaw.

## Install

```bash
npm i
```

## Login (browser flow)

```bash
./bin/codex-oauth-broker.js login
```

Stores credentials JSON in Keychain service:
- `openai-codex.oauth-broker/creds`

## Create local shared secret

```bash
./bin/codex-oauth-broker.js secret:init
```

Stores the secret in Keychain service:
- `openai-codex.oauth-broker/secret`

## Run broker

```bash
./bin/codex-oauth-broker.js serve --port 31415
```

Healthcheck:

```bash
curl -H "X-Local-Auth: <secret>" http://127.0.0.1:31415/healthz
```

## Configure OpenClaw
Configure OpenClaw’s OpenAI base URL to:

- `http://127.0.0.1:31415`

and set header `X-Local-Auth: <secret>` if OpenClaw supports custom headers.

## Limitations
- Not a perfect boundary against same-user compromise.
- Still reduces at-rest token exposure and keeps refresh creds out of OpenClaw state.

