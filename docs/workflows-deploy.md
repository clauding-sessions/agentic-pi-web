# Running workflows on a server

Workflows run inside Pi Web (see [docker.md](docker.md) for the container itself). This page covers what a 24/7 deployment adds: webhooks from the internet, the credential key, restarts and health checks.

## What is public

| Path | Who may call it | Guard |
|---|---|---|
| `/webhook/<path>` | anyone who knows the URL, while the workflow is active | the Webhook node's own authentication (header, Basic or HMAC), IP allow-list, rate limit |
| `/webhook-test/<path>` | anyone, for 120 s after *Listen for test event* in the editor, once | the same |
| `/webhook-waiting/<execution>/<token>` | anyone who has the one-time URL of a waiting Wait node | the 32-byte token, valid for one call |
| `/form/<path>` | anyone who knows the URL, while the workflow is active | the Form Trigger's Basic Auth (optional), field checks, rate limit |
| `/form-test/<path>` | anyone, for 120 s after *Listen for test event*, until one submission | the same |
| `/form-waiting/<execution>/<token>` | whoever has the one-time URL of the next form page (`$execution.resumeFormUrl`) | the token |
| `/chat/<id>`, `/chat-test/<id>` | anyone who knows the URL (test: while the editor listens, renewed by each message) | the Chat Trigger's Basic Auth (optional), rate limit, CORS allow-list for the embedded mode |
| `/api/workflows/health` | anyone | answers only `{ "status": … }` without a login |
| `/workflows/oauth2/callback` | the OAuth2 provider's redirect, in the owner's browser | `PI_WEB_PASSWORD` (the owner is logged in), one-time `state` valid 10 min, PKCE where chosen |
| everything else | the owner | `PI_WEB_PASSWORD` |

A Webhook node without authentication shows a warning in the editor: anyone who knows its URL can start the workflow.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `PI_WEB_PUBLIC_URL` | – | Base of webhook URLs and links in notifications, e.g. `https://pi.example.com`. Without it the URL is derived from `X-Forwarded-Proto` / `X-Forwarded-Host` or the request |
| `PI_WEB_ENCRYPTION_KEY` | – | 32 bytes as Base64 or hex for the credentials (AES-256-GCM). Without it `~/.pi/agent/workflows.key` (mode 0600) is created on first use |
| `PI_WEB_WORKFLOWS` | `1` | `0` turns triggers off (editing and manual runs stay) |
| `PI_WEB_WORKFLOW_SHUTDOWN_GRACE_MS` | `30000` | How long running executions may finish on shutdown |
| `PI_WEB_WEBHOOK_SYNC_TIMEOUT_MS` | `300000` | How long a webhook with *When the last node finishes* waits before it answers 504 |
| `PI_WEB_WORKFLOW_ENV_ALLOW` | – | Names readable as `$env` in expressions |
| `PI_WEB_WORKFLOW_BUNDLED_PLUGINS` | `1` | `0` leaves out the bundled connectors (HTTP Request, E-Mail, GitHub, Telegram); a path loads bundled plugins from another folder |

**OAuth2 credentials** redirect to `<public URL>/workflows/oauth2/callback`; register exactly that URL with the service (the credential dialog shows it). Behind a reverse proxy, set `PI_WEB_PUBLIC_URL` so the URL is the one the browser sees.

**Polling triggers need no public URL**: the Email Trigger (IMAP), the GitHub Trigger (repository events) and the Telegram Trigger (long polling) call out from Pi Web. A Telegram bot that has a webhook set elsewhere answers getUpdates with 409; the trigger then waits a minute and retries.

Generate a key with `openssl rand -base64 32`. **Back it up separately**: without it, stored credentials cannot be decrypted, and Pi Web never replaces a missing key while encrypted credentials exist (the Credentials page then says the key does not match).

## Docker

`compose.yaml` already sets `stop_grace_period: 45s` (grace time plus margin) and passes `PI_WEB_PUBLIC_URL` and `PI_WEB_ENCRYPTION_KEY` from `.env`:

```env
PI_WEB_PASSWORD=…
PI_WEB_PUBLIC_URL=https://pi.example.com
PI_WEB_ENCRYPTION_KEY=…
```

The image's health check calls `/api/workflows/health`: healthy while the workflow manager is `ready` or `passive`.

Everything workflows keep lives in the agent volume (`/home/node/.pi/agent`): `workflows/*.json`, `workflows.db`, `workflows.key` (when no key is set), `workflows.lock`.

### Restarts and missed schedule runs

On start, Pi Web takes the lock `workflows.lock`, marks executions that were running as `crashed`, and activates every active workflow again. A schedule that fell due while Pi Web was down follows the workflow's *Missed schedule runs* setting: *Run once* (default) starts one execution with `$execution.customData.missed` = the number of missed runs, *Run all* catches up to *At most* runs, *Skip* only moves on. Runs older than 7 days are never caught up.

### More than one process

Only one Pi Web process per agent directory runs triggers. A second one (for example `pi-web` started next to the container on the same volume) is *passive*: it edits and runs workflows manually, shows "Triggers run in process …", and takes over within 30 s after the first one stops.

## Reverse proxy

Expose `/webhook*`, `/form*` and `/chat*` publicly; keep everything else behind a VPN or an IP allow-list in addition to the password if you can. Server-sent events (`/api/**/events`) must not be buffered (see [http2.md](http2.md)). The proxy must **set** `X-Forwarded-For`: route handlers see no socket address, so the Webhook node's IP allow-list uses the rightmost `X-Forwarded-For` entry, the one the proxy appended.

### Caddy

```caddy
pi.example.com {
	@webhooks path /webhook/* /webhook-test/* /webhook-waiting/* /form/* /form-test/* /form-waiting/* /chat/* /chat-test/*
	handle @webhooks {
		request_body {
			max_size 16MB
		}
		reverse_proxy 127.0.0.1:30141 {
			# a chat answer streams
			flush_interval -1
			transport http {
				read_timeout 310s
			}
		}
	}
	handle {
		@outside not remote_ip 10.0.0.0/8 192.168.0.0/16
		respond @outside 403
		reverse_proxy 127.0.0.1:30141 {
			flush_interval -1
		}
	}
}
```

### nginx

```nginx
server {
  server_name pi.example.com;
  listen 443 ssl http2;

  location ~ ^/(webhook(-test|-waiting)?|form(-test|-waiting)?|chat(-test)?)/ {
    client_max_body_size 16m;
    proxy_read_timeout 310s;
    proxy_buffering off;   # a chat answer streams
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_pass http://127.0.0.1:30141;
  }

  location ~ ^/api/.*/events {
    allow 10.0.0.0/8; deny all;
    proxy_buffering off;
    proxy_read_timeout 1h;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_pass http://127.0.0.1:30141;
  }

  location / {
    allow 10.0.0.0/8; deny all;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_pass http://127.0.0.1:30141;
  }
}
```

Set `PI_WEB_ALLOWED_HOSTS=pi.example.com` so the UI's origin checks accept the public host.

## Webhook signatures

Choose *HMAC signature* as the Webhook's authentication and create an *HMAC Signature* credential:

- **GitHub**: preset *GitHub*, secret = the webhook secret; checks `X-Hub-Signature-256` (`sha256=…`) over the raw body.
- **Stripe**: preset *Stripe*, secret = the endpoint's signing secret (`whsec_…`); checks `Stripe-Signature` with a 5-minute timestamp tolerance.
- **Custom**: header, algorithm (SHA-1/256/512), hex or Base64, optional prefix.

The signature header, `Authorization`, `Cookie`, `X-Api-Key` and credential values are replaced by `***` before an execution is stored.
