import { bindings, defineConfig, defineWorker, triggers } from "@cloudflare/config/public";

export const worker = defineWorker({
  name: "tesla-charge-tracker",
  compatibilityDate: "2026-12-31",
  compatibilityFlags: ["nodejs_compat"],
  entrypoint: "./src/index.ts",

  // Reachable only via the custom domain (protected by Cloudflare Access);
  // the workers.dev hostname and version preview URLs stay disabled.
  workersDev: false,
  previewUrls: false,

  // Free plan allows up to 3 cron triggers per Worker.
  // Polling every 30 minutes stays well under Tesla's $10/month free credit
  // (only queries vehicle_data when the vehicle is already online).
  triggers: [
    triggers.scheduled({
      schedule: "*/30 * * * *",
    }),
  ],

  observability: {
    enabled: true,
    logs: {
      enabled: true,
      headSamplingRate: 1,
    },
    traces: {
      enabled: true,
      headSamplingRate: 0.1,
    },
  },

  env: {
    // D1 database storing encrypted OAuth tokens, vehicle state, and 100% charge events.
    // After creating your database with `cf d1 create --name tesla-charge-tracker`,
    // replace `id` if you want to pin it explicitly.
    DB: bindings.d1({
      name: "tesla-charge-tracker",
    }),

    // Non-secret configuration variables
    // Tesla Fleet API region: "na" (North America & Asia-Pacific), "eu" (Europe/Middle East/Africa), or "cn" (China)
    TESLA_REGION: bindings.text("eu" as string),
    // Optional: track a specific VIN only (empty string tracks all vehicles on the account).
    TESLA_VIN: bindings.text("" as string),

    // Secrets (never commit values; set in Cloudflare Dashboard -> Settings -> Variables and Secrets, or via `npx wrangler secret put <NAME> --name tesla-charge-tracker`)
    // Your Worker's public origin (no trailing slash), e.g. https://tesla-tracker.example.com
    // Used for OAuth redirect_uri (`${APP_BASE_URL}/auth/callback`) and partner domain registration.
    APP_BASE_URL: bindings.secret(),
    TESLA_CLIENT_ID: bindings.secret(),
    TESLA_CLIENT_SECRET: bindings.secret(),
    // EC P-256 public key in PEM format served at /.well-known/appspecific/com.tesla.3p.public-key.pem
    TESLA_PUBLIC_KEY_PEM: bindings.secret(),
    // 32-byte base64 key used for AES-256-GCM encryption of OAuth tokens stored in D1
    TOKEN_ENCRYPTION_KEY: bindings.secret(),
    // Bearer token protecting /api/* and /admin/* endpoints
    ADMIN_TOKEN: bindings.secret(),
  },
});

export default defineConfig({ worker });
