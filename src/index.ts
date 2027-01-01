import {
  extractDomain,
  getRegionEndpoints,
  logError,
  logInfo,
  normalizeBaseUrl,
  normalizePem,
  OAUTH_STATE_TTL_MS,
} from "./config.ts";
import { generateRandomState, timingSafeEqualStrings } from "./crypto.ts";
import { renderCallbackPage, renderDashboardPage } from "./dashboard.ts";
import { FAVICON_SVG, getAppleTouchIconPng } from "./icon.ts";
import {
  consumeOAuthState,
  createOAuthState,
  getOAuthTokenMetadata,
  listFullChargeEvents,
  listPollTraces,
  listRecentChargeSamples,
  listVehicleStates,
  saveOAuthTokens,
} from "./db.ts";
import { inspectChargeState, runChargePoll } from "./poller.ts";
import {
  buildAuthorizeUrl,
  exchangeAuthorizationCode,
  fetchPartnerToken,
  registerPartnerAccount,
  TeslaApiError,
} from "./tesla.ts";
import type { Env } from "./types.ts";

function extractBearerToken(request: Request): string {
  const header = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() ?? "";
}

async function requireAdmin(request: Request, env: Env): Promise<Response | null> {
  const provided = extractBearerToken(request);
  const valid = await timingSafeEqualStrings(provided, env.ADMIN_TOKEN);
  if (!valid) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}

function getRedirectUri(env: Env): string {
  return `${normalizeBaseUrl(env.APP_BASE_URL)}/auth/callback`;
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method.toUpperCase();

  // 1. Public health check (no private data)
  if (method === "GET" && pathname === "/health") {
    return Response.json({ ok: true });
  }

  // 2. Public EC P-256 key required by Tesla Fleet API partner verification
  if (method === "GET" && pathname === "/.well-known/appspecific/com.tesla.3p.public-key.pem") {
    const pem = normalizePem(env.TESLA_PUBLIC_KEY_PEM);
    if (!pem.includes("BEGIN PUBLIC KEY")) {
      return new Response("Public key is not configured.", { status: 503 });
    }
    return new Response(pem, {
      status: 200,
      headers: {
        "Content-Type": "application/x-pem-file",
        "Cache-Control": "public, max-age=300",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  // 3. Minimal dashboard shell (contains zero vehicle data; loads data after unlock)
  if (method === "GET" && pathname === "/") {
    return htmlResponse(renderDashboardPage());
  }

  // 3b. App icons for browser tabs and iOS Add to Home Screen
  if (method === "GET" && pathname === "/apple-touch-icon.png") {
    return new Response(getAppleTouchIconPng(), {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": "public, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  if (method === "GET" && pathname === "/favicon.svg") {
    return new Response(FAVICON_SVG, {
      status: 200,
      headers: {
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Cache-Control": "public, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  // 4. OAuth 2.0 callback (validated via single-use CSRF state in D1)
  if (method === "GET" && pathname === "/auth/callback") {
    const oauthError = url.searchParams.get("error");
    if (oauthError) {
      return htmlResponse(
        renderCallbackPage({
          ok: false,
          title: "Authorization cancelled",
          message: `Tesla returned an error: ${oauthError}`,
        }),
        400,
      );
    }

    const code = url.searchParams.get("code") ?? "";
    const state = url.searchParams.get("state") ?? "";
    if (!code || !state) {
      return htmlResponse(
        renderCallbackPage({
          ok: false,
          title: "Missing parameters",
          message: "Expected both 'code' and 'state' query parameters from Tesla.",
        }),
        400,
      );
    }

    const nowMs = Date.now();
    const validState = await consumeOAuthState(env.DB, state, nowMs);
    if (!validState) {
      return htmlResponse(
        renderCallbackPage({
          ok: false,
          title: "Invalid or expired session",
          message: "The authorization state expired or was already used. Please start again.",
        }),
        400,
      );
    }

    const endpoints = getRegionEndpoints(env.TESLA_REGION);
    const tokens = await exchangeAuthorizationCode({
      endpoints,
      clientId: env.TESLA_CLIENT_ID,
      clientSecret: env.TESLA_CLIENT_SECRET,
      code,
      redirectUri: getRedirectUri(env),
    });

    if (!tokens.refresh_token) {
      return htmlResponse(
        renderCallbackPage({
          ok: false,
          title: "Missing refresh token",
          message:
            "Tesla did not return a refresh_token. Ensure offline_access scope is enabled on your app.",
        }),
        502,
      );
    }

    await saveOAuthTokens(
      env.DB,
      env.TOKEN_ENCRYPTION_KEY,
      {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        tokenType: tokens.token_type,
        scope: tokens.scope ?? "",
        expiresAt: nowMs + tokens.expires_in * 1000,
      },
      new Date(nowMs).toISOString(),
    );

    logInfo("oauth_connected", { region: endpoints.region });
    return htmlResponse(
      renderCallbackPage({
        ok: true,
        title: "Tesla account connected",
        message:
          "Encrypted tokens were saved in D1. The tracker will check your vehicle every 30 minutes while it is online.",
      }),
    );
  }

  // 5. Protected: Start OAuth login flow (returns authorizeUrl without placing secrets in URLs)
  if (method === "POST" && pathname === "/api/auth/start") {
    const denied = await requireAdmin(request, env);
    if (denied) return denied;

    const endpoints = getRegionEndpoints(env.TESLA_REGION);
    const state = generateRandomState();
    await createOAuthState(env.DB, state, Date.now(), OAUTH_STATE_TTL_MS);

    const authorizeUrl = buildAuthorizeUrl({
      endpoints,
      clientId: env.TESLA_CLIENT_ID,
      redirectUri: getRedirectUri(env),
      state,
    });
    return Response.json({ authorizeUrl });
  }

  // 6. Protected: Register domain & public key as a Tesla partner account
  if (method === "POST" && pathname === "/admin/register-partner") {
    const denied = await requireAdmin(request, env);
    if (denied) return denied;

    const endpoints = getRegionEndpoints(env.TESLA_REGION);
    const domain = extractDomain(env.APP_BASE_URL);
    const partnerToken = await fetchPartnerToken({
      endpoints,
      clientId: env.TESLA_CLIENT_ID,
      clientSecret: env.TESLA_CLIENT_SECRET,
    });
    const result = await registerPartnerAccount({
      endpoints,
      partnerToken: partnerToken.access_token,
      domain,
    });

    logInfo("partner_registered", { domain, region: endpoints.region });
    return Response.json({ ok: true, domain, region: endpoints.region, tesla: result });
  }

  // 7. Protected: Status summary (no raw tokens returned)
  if (method === "GET" && pathname === "/api/status") {
    const denied = await requireAdmin(request, env);
    if (denied) return denied;

    const [auth, vehicles, recentSamples, recentPolls] = await Promise.all([
      getOAuthTokenMetadata(env.DB),
      listVehicleStates(env.DB),
      listRecentChargeSamples(env.DB, { limit: 20 }),
      listPollTraces(env.DB, { limit: 20 }),
    ]);

    return Response.json({
      region: getRegionEndpoints(env.TESLA_REGION).region,
      appBaseUrl: normalizeBaseUrl(env.APP_BASE_URL),
      trackedVin: env.TESLA_VIN.trim() || null,
      auth,
      vehicles,
      recentSamples,
      recentPolls,
    });
  }

  // 8. Protected: List recorded 100% charge events
  if (method === "GET" && pathname === "/api/events") {
    const denied = await requireAdmin(request, env);
    if (denied) return denied;

    const vin = url.searchParams.get("vin")?.trim() || undefined;
    const rawLimit = Number(url.searchParams.get("limit") ?? "100");
    const limit = Number.isFinite(rawLimit) ? rawLimit : 100;

    const events = await listFullChargeEvents(env.DB, { vin, limit });
    return Response.json({ events });
  }

  // 9. Protected: Manually trigger a charge poll
  if (method === "POST" && pathname === "/api/poll") {
    const denied = await requireAdmin(request, env);
    if (denied) return denied;

    const summary = await runChargePoll(env, "manual");
    const status = summary.status === "error" ? 502 : 200;
    return Response.json(summary, { status });
  }

  // 10. Protected: Manually inspect all charge_state attributes with descriptions
  if (method === "POST" && pathname === "/api/charge-state") {
    const denied = await requireAdmin(request, env);
    if (denied) return denied;

    const summary = await inspectChargeState(env);
    const status = summary.status === "error" ? 502 : 200;
    return Response.json(summary, { status });
  }

  return Response.json({ error: "Not found" }, { status: 404 });
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    try {
      return await handleRequest(request, env);
    } catch (err) {
      if (err instanceof TeslaApiError) {
        logError("tesla_api_error", {
          status: err.status,
          error: err.message,
          path: new URL(request.url).pathname,
        });
        return Response.json(
          { error: err.message, teslaStatus: err.status },
          { status: err.status >= 400 && err.status < 600 ? 502 : 500 },
        );
      }
      logError("unhandled_fetch_error", {
        error: err instanceof Error ? err.message : String(err),
        path: new URL(request.url).pathname,
      });
      return Response.json({ error: "Internal server error" }, { status: 500 });
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runChargePoll(env, "cron", { nowMs: controller.scheduledTime }).catch((err) => {
        logError("unhandled_scheduled_error", {
          cron: controller.cron,
          error: err instanceof Error ? err.message : String(err),
        });
      }),
    );
  },
} satisfies ExportedHandler<Env>;
