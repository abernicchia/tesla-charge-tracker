# Tesla 100% Charge Tracker (Cloudflare Free Plan)

A lightweight **Cloudflare Workers + D1 + Cron Triggers** app that uses the [Tesla Fleet API](https://developer.tesla.com/docs/fleet-api/getting-started/what-is-fleet-api) to detect and permanently record every time your Tesla reaches **100% charge**.

Built to stay comfortably inside **both** free tiers:
- **Cloudflare Free Plan**: 1 Worker (tiny CPU/memory), 1 D1 SQLite database (500 MB / 5M reads / 100k writes per day), 1 Cron Trigger (`*/30 * * * *`).
- **Tesla Fleet API Free Credit ($10/month)**: Checks `GET /api/1/vehicles` first and **only** calls `GET /api/1/vehicles/{vin}/vehicle_data?endpoints=charge_state` when the vehicle is already `online`. It **never** sends `wake_up`, so it won't drain your battery or burn credits on HTTP `408` errors.

---

## Features

- **Public Key Hosting**: Automatically serves `/.well-known/appspecific/com.tesla.3p.public-key.pem`.
- **OAuth 2.0 Third-Party Token Flow**: Single-use CSRF `state` stored in D1, automatic refresh token rotation (access tokens expire every 8 hours; rotated refresh tokens are saved back to D1).
- **Encrypted Token Storage**: OAuth access & refresh tokens are encrypted at rest in D1 using **AES-256-GCM** (Web Crypto) with `TOKEN_ENCRYPTION_KEY`.
- **Edge-Triggered 100% Detection**: Records a single row in `full_charge_events` when battery reaches `100%` (with hysteresis at `98%`, or reset when actively charging below `100%`) to avoid duplicate rows while parked at 100%.
- **Protected Dashboard & API**: Minimal dark-mode dashboard at `/` unlocked with `ADMIN_TOKEN` (sent via `Authorization: Bearer` header, never in URLs).

---

## Project Structure

- `cloudflare.config.ts` — Typed `cf` config (D1 binding, `*/30 * * * *` cron trigger, observability logs & traces, vars, secrets)
- `migrations/0001_initial.sql` — Initial D1 schema (`oauth_tokens`, `oauth_states`, `vehicle_state`, `full_charge_events`, `charge_samples`)
- `migrations/0002_poll_traces.sql` — Rolling poll execution trace table (`poll_traces`)
- `src/index.ts` — Worker `fetch` + `scheduled` handlers and routes
- `src/poller.ts` — Token refresh, online-only polling, and 100% transition detection
- `src/tesla.ts` — Tesla Fleet API & OAuth 2.0 client
- `src/crypto.ts` — AES-256-GCM encryption and constant-time secret comparison
- `src/db.ts` — Parameterized D1 queries
- `src/dashboard.ts` — Minimal dashboard and OAuth callback pages
- `test/tracker.test.ts` — Unit & route tests (Vitest)

---

## Setup & Deployment

### 1. Prerequisites

- Node.js **22.18+**
- Cloudflare CLI (`cf`) installed and authenticated (`cf auth login`)
- A Tesla account with MFA enabled and an app registered at [developer.tesla.com](https://developer.tesla.com)
- A **custom domain** on Cloudflare (recommended/required by Tesla for partner registration and `allowed_origins`)

### 2. Generate keys & secrets

```bash
# 1. Generate Tesla EC P-256 keypair (keep private-key.pem secret; NEVER commit it)
openssl ecparam -name prime256v1 -genkey -noout -out private-key.pem
openssl ec -in private-key.pem -pubout -out public-key.pem

# 2. Generate AES-256-GCM encryption key for D1 token storage
openssl rand -base64 32

# 3. Generate ADMIN_TOKEN for the dashboard & API
openssl rand -hex 32
```

Copy `.env.example` to `.env` and fill in:
- `APP_BASE_URL`: your public HTTPS origin (no trailing slash), e.g. `https://tesla-tracker.yourdomain.com`
- `TESLA_CLIENT_ID`
- `TESLA_CLIENT_SECRET`
- `TESLA_PUBLIC_KEY_PEM` (contents of `public-key.pem`, using literal `\n` on one line)
- `TOKEN_ENCRYPTION_KEY`
- `ADMIN_TOKEN`

### 3. Configure `cloudflare.config.ts`

Update `env` in `cloudflare.config.ts`:
- `TESLA_REGION`: `"na"` (North America & Asia-Pacific), `"eu"` (Europe/Middle East/Africa), or `"cn"` (China)
- `TESLA_VIN`: optional VIN filter (leave `""` to track all vehicles on your account)

### 4. Create the D1 database & apply migrations

```bash
# Create remote D1 database
# (skip if you already deployed: the first `cf deploy` provisions it automatically)
npx cf d1 create --name tesla-charge-tracker

# Find the database ID (`uuid`)
npx cf d1 list --name tesla-charge-tracker

# Apply the schema to the remote database (requires the ID, not the name or binding)
npm run db:migrate:remote -- <database-id>
```

### 5. Deploy Worker & configure secrets

```bash
npm install
npm test
npm run typecheck
npm run deploy
```

> Configure the 6 secrets (`APP_BASE_URL`, `TESLA_CLIENT_ID`, `TESLA_CLIENT_SECRET`, `TESLA_PUBLIC_KEY_PEM`, `TOKEN_ENCRYPTION_KEY`, `ADMIN_TOKEN`) in the Cloudflare Dashboard under **Workers & Pages → `tesla-charge-tracker` → Settings → Variables and Secrets** (type **Secret**).
> Attach your custom domain to the `tesla-charge-tracker` Worker in the Cloudflare Dashboard (or add a `triggers.fetch(...)` / `domains` entry in `cloudflare.config.ts`).

### 6. Complete Tesla Developer Portal onboarding

1. In [developer.tesla.com](https://developer.tesla.com), set:
   - **Allowed Origin**: `https://tesla-tracker.yourdomain.com`
   - **Allowed Redirect URI**: `https://tesla-tracker.yourdomain.com/auth/callback`
   - **Scopes**: `openid`, `offline_access`, `vehicle_device_data`
2. Verify your public key is reachable:
   ```bash
   curl https://tesla-tracker.yourdomain.com/.well-known/appspecific/com.tesla.3p.public-key.pem
   ```
3. Open `https://tesla-tracker.yourdomain.com/`, unlock with your `ADMIN_TOKEN`, then:
   - Click **Register Domain** (calls `POST /admin/register-partner` → Tesla `POST /api/1/partner_accounts`)
   - Click **Connect Tesla** (completes OAuth 2.0 flow and stores encrypted tokens in D1)
   - Click **Poll Now** to verify your vehicle is retrieved

> **Note:** Tesla refresh tokens expire after **3 months** (or when your Tesla password changes). If logs show `401 login_required`, open the dashboard and click **Connect Tesla** again.

### 7. Lock down with Cloudflare Access (recommended)

`cloudflare.config.ts` disables `workers.dev` and version preview URLs (`workersDev: false`, `previewUrls: false`) so all HTTP traffic goes through your custom domain. To put the app behind **Cloudflare Access** while keeping Tesla's public key reachable:

1. **Create an Allow policy** in **Zero Trust → Access controls → Policies → Add a policy**:
   - **Action:** `Allow`
   - **Session duration:** `24h` (or your preference)
   - **Rule:** **Include** → **Emails** → your email address
2. **Create a Self-hosted application** in **Zero Trust → Access controls → Applications → Create new application → Self-hosted and private**:
   - Select **Add public hostname**, choose your custom domain, and leave the **path empty** so every route is protected (Access is deny-by-default).
   - Attach the **Allow** policy from step 1 and select your login method (e.g. One-time PIN or Google).
   - *(Dashboard workaround)* If clicking **Create** fails with `use_clientless_isolation_app_launcher_url can only be enabled for apps with private destinations`, remove any empty private hostname/IP row on the form or create the app with `cf zero-trust access applications create` setting `"use_clientless_isolation_app_launcher_url": false`.
3. **Keep Tesla's public key public** using a public path override (no separate Bypass app needed):
   - Edit the application → **Destinations → Public path overrides → Manage public paths**.
   - Add the exact pattern `/.well-known/appspecific/com.tesla.3p.public-key.pem`, select **Apply**, and **Save** the application.
4. **Verify** from an unauthenticated shell:
   ```bash
   # Should return 200 with the PEM public key
   curl -i https://tesla-tracker.yourdomain.com/.well-known/appspecific/com.tesla.3p.public-key.pem

   # Should redirect (302) to Cloudflare Access login
   curl -i https://tesla-tracker.yourdomain.com/health
   ```

> **Note:** `GET /auth/callback` is a browser redirect from Tesla back to your already-authenticated Access session, so it does not need to be public. Cron polling (`scheduled`) runs internally on Cloudflare and is unaffected by Access.

---

## API Endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/health` | Public | Minimal health check (`{ "ok": true }`) |
| `GET` | `/.well-known/appspecific/com.tesla.3p.public-key.pem` | Public | Serves EC P-256 public key for Tesla |
| `GET` | `/` | Public shell | Dashboard UI (no car data until unlocked) |
| `GET` | `/auth/callback` | CSRF `state` | Tesla OAuth 2.0 redirect handler |
| `POST` | `/api/auth/start` | `Bearer ADMIN_TOKEN` | Generates OAuth state and returns `{ authorizeUrl }` |
| `POST` | `/admin/register-partner` | `Bearer ADMIN_TOKEN` | Registers domain with Tesla `partner_accounts` |
| `GET` | `/api/status` | `Bearer ADMIN_TOKEN` | Auth metadata, latest vehicle states, recent samples, recent poll traces |
| `GET` | `/api/events?vin=&limit=100` | `Bearer ADMIN_TOKEN` | Lists recorded 100% charge events |
| `POST` | `/api/poll` | `Bearer ADMIN_TOKEN` | Manually runs a charge check |

---

## Database Schema

Defined in `migrations/0001_initial.sql` and `migrations/0002_poll_traces.sql` (Cloudflare D1 / SQLite):

| Table | Purpose | When Modified |
|---|---|---|
| `oauth_tokens` | Single-row (`id = 1`) store for AES-256-GCM encrypted Tesla OAuth access & refresh tokens, token type, scope, and expiry. | **Upserted** on `GET /auth/callback` after completing OAuth login, and during a poll (cron or `POST /api/poll`) whenever the access token is within 5 minutes of expiry and gets refreshed. |
| `oauth_states` | Short-lived, single-use CSRF `state` tokens (10-minute TTL) for validating the OAuth 2.0 callback. | **Expired rows deleted & new row inserted** on `POST /api/auth/start`; **deleted** (atomically consumed) on `GET /auth/callback`. |
| `vehicle_state` | Latest known state and charge snapshot per vehicle (keyed by `vin`), including `is_at_full` for edge-triggered 100% detection, `last_sample_at`, `last_checked_at`, and `last_error`. | **Upserted** on every poll (cron or `POST /api/poll`) for each tracked vehicle: full charge fields + `is_at_full` when `online` and `charge_state` succeeds (clearing `last_error`), or status/error fields only when `asleep`/`offline`, HTTP `408`, or on API error. |
| `full_charge_events` | Permanent append-only log of every time a vehicle reaches `100%` charge (`reached_at`, battery/charger metrics, `source`: `cron` or `manual`). | **Inserted** during a poll (batched with `vehicle_state` and `charge_samples`) only when `battery_level >= 100` and `vehicle_state.is_at_full` was previously `0` (resets at `<= 98%` or while actively `Charging` below `100%`). Never updated or deleted. |
| `charge_samples` | Append-only history of charge readings collected while a vehicle is online (used for recent trend inspection in `/api/status`). | **Inserted** during a poll (batched with `vehicle_state`) every time a tracked vehicle is `online` and `charge_state` is successfully fetched. Never updated or deleted. |
| `poll_traces` | Rolling log of every poll execution (`checked_at`, `source`, `status`, `token_refreshed`, vehicle/poll/full-event counts, per-vehicle `details_json`, `error`) to verify cron & manual polls ran as expected. | **Inserted & pruned to the latest 100 rows** (in a single D1 batch) at the end of every cron run or manual `POST /api/poll`, regardless of outcome (`ok`, `not_authenticated`, or `error`). |

---

## Local Development

```bash
npm run db:migrate:local -- <database-id>
npm run dev
```
