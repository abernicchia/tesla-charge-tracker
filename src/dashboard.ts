export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderCallbackPage(input: {
  ok: boolean;
  title: string;
  message: string;
}): string {
  const accent = input.ok ? "#0f766e" : "#b91c1c";
  const badge = input.ok ? "Connected" : "Error";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(input.title)} — Tesla Charge Tracker</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; }
    main { max-width: 480px; width: 100%; background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 28px; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: ${accent}; color: #fff; margin-bottom: 12px; }
    h1 { margin: 0 0 8px; font-size: 22px; }
    p { margin: 0 0 20px; color: #cbd5e1; line-height: 1.5; }
    a { display: inline-block; background: #38bdf8; color: #0f172a; font-weight: 600; text-decoration: none; padding: 10px 16px; border-radius: 8px; }
  </style>
</head>
<body>
  <main>
    <span class="badge">${escapeHtml(badge)}</span>
    <h1>${escapeHtml(input.title)}</h1>
    <p>${escapeHtml(input.message)}</p>
    <a href="/">Back to Dashboard</a>
  </main>
</body>
</html>`;
}

export function renderDashboardPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="apple-mobile-web-app-title" content="Tesla Charge" />
  <meta name="theme-color" content="#0b1120" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
  <title>Tesla 100% Charge Tracker</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #0b1120; color: #e2e8f0; margin: 0; padding: 24px; line-height: 1.5; }
    .container { max-width: 960px; margin: 0 auto; }
    header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 24px; }
    h1 { margin: 0; font-size: 24px; }
    .subtitle { color: #94a3b8; font-size: 14px; margin-top: 2px; }
    .card { background: #111827; border: 1px solid #1f2937; border-radius: 12px; padding: 20px; margin-bottom: 18px; }
    .row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    input[type="password"] { flex: 1; min-width: 220px; background: #0f172a; color: #f8fafc; border: 1px solid #334155; border-radius: 8px; padding: 10px 12px; font-size: 14px; }
    button { background: #38bdf8; color: #0f172a; border: 0; border-radius: 8px; padding: 10px 14px; font-weight: 600; font-size: 14px; cursor: pointer; }
    button.secondary { background: #1e293b; color: #e2e8f0; border: 1px solid #334155; }
    button:disabled { opacity: 0.6; cursor: not-allowed; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 14px; }
    .vehicle { background: #0f172a; border: 1px solid #1f2937; border-radius: 10px; padding: 14px; }
    .soc { font-size: 28px; font-weight: 700; color: #38bdf8; }
    .muted { color: #94a3b8; font-size: 13px; }
    .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; background: #1e293b; color: #cbd5e1; }
    .pill.ok { background: #064e3b; color: #6ee7b7; }
    .pill.warn { background: #78350f; color: #fcd34d; }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid #1f2937; }
    th { color: #94a3b8; font-weight: 500; font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; }
    .status-msg { margin-top: 10px; font-size: 13px; color: #93c5fd; }
    .status-msg.err { color: #fca5a5; }
    .hidden { display: none; }
    .table-wrap { overflow-x: auto; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; color: #7dd3fc; }
    .charge-state-vehicle { margin-bottom: 18px; }
    .charge-state-vehicle:last-child { margin-bottom: 0; }
    .charge-state-header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div>
        <h1>Tesla 100% Charge Tracker</h1>
        <div class="subtitle">Cloudflare Workers + D1 &middot; Free-plan Fleet API monitor</div>
      </div>
      <span id="auth-pill" class="pill">Locked</span>
    </header>

    <section class="card" id="login-card">
      <form id="token-form" class="row">
        <input id="admin-token" type="password" placeholder="Enter ADMIN_TOKEN" autocomplete="off" required />
        <button type="submit">Unlock</button>
      </form>
      <div id="login-msg" class="status-msg hidden"></div>
    </section>

    <section id="app" class="hidden">
      <div class="card">
        <div class="row" style="justify-content: space-between;">
          <div>
            <strong>Connection</strong>
            <div id="connection-summary" class="muted">Loading...</div>
          </div>
          <div class="row">
            <button id="btn-poll" type="button">Poll Now</button>
            <button id="btn-charge-state" class="secondary" type="button">Get Charge State</button>
            <button id="btn-connect" class="secondary" type="button">Connect Tesla</button>
            <button id="btn-register" class="secondary" type="button">Register Domain</button>
            <button id="btn-lock" class="secondary" type="button">Lock</button>
          </div>
        </div>
        <div id="action-msg" class="status-msg hidden"></div>
      </div>

      <div class="card">
        <h2 style="margin: 0 0 12px; font-size: 16px;">Vehicles</h2>
        <div id="vehicles" class="grid"><div class="muted">No vehicles recorded yet.</div></div>
      </div>

      <div id="charge-state-card" class="card hidden">
        <div class="row" style="justify-content: space-between; margin-bottom: 12px;">
          <div>
            <h2 style="margin: 0; font-size: 16px;">Charge State Attributes</h2>
            <div id="charge-state-meta" class="muted"></div>
          </div>
          <button id="btn-hide-charge-state" class="secondary" type="button">Hide</button>
        </div>
        <div id="charge-state-content"></div>
      </div>

      <div class="card">
        <div class="row" style="justify-content: space-between; margin-bottom: 12px;">
          <h2 style="margin: 0; font-size: 16px;">100% Charge History</h2>
          <button id="btn-refresh" class="secondary" type="button">Refresh</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Reached At</th>
                <th>Vehicle</th>
                <th>Level</th>
                <th>Range</th>
                <th>State</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody id="events-body">
              <tr><td colspan="6" class="muted">No 100% charge events recorded yet.</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
  </div>

  <script>
    const STORAGE_KEY = "tesla_tracker_admin_token";
    const els = {
      authPill: document.getElementById("auth-pill"),
      loginCard: document.getElementById("login-card"),
      loginMsg: document.getElementById("login-msg"),
      tokenForm: document.getElementById("token-form"),
      tokenInput: document.getElementById("admin-token"),
      app: document.getElementById("app"),
      connectionSummary: document.getElementById("connection-summary"),
      vehicles: document.getElementById("vehicles"),
      eventsBody: document.getElementById("events-body"),
      actionMsg: document.getElementById("action-msg"),
      btnPoll: document.getElementById("btn-poll"),
      btnChargeState: document.getElementById("btn-charge-state"),
      btnHideChargeState: document.getElementById("btn-hide-charge-state"),
      chargeStateCard: document.getElementById("charge-state-card"),
      chargeStateMeta: document.getElementById("charge-state-meta"),
      chargeStateContent: document.getElementById("charge-state-content"),
      btnConnect: document.getElementById("btn-connect"),
      btnRegister: document.getElementById("btn-register"),
      btnRefresh: document.getElementById("btn-refresh"),
      btnLock: document.getElementById("btn-lock"),
    };

    function getToken() {
      return sessionStorage.getItem(STORAGE_KEY) || "";
    }

    function showMessage(el, text, isErr) {
      el.textContent = text;
      el.classList.remove("hidden", "err");
      if (isErr) el.classList.add("err");
    }

    function formatDate(iso) {
      if (!iso) return "—";
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
    }

    async function apiFetch(path, options) {
      const res = await fetch(path, {
        ...options,
        headers: {
          Authorization: "Bearer " + getToken(),
          "Content-Type": "application/json",
          ...(options && options.headers ? options.headers : {}),
        },
      });
      if (res.status === 401) {
        sessionStorage.removeItem(STORAGE_KEY);
        throw new Error("Invalid ADMIN_TOKEN.");
      }
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || ("Request failed (" + res.status + ")"));
      }
      return data;
    }

    function renderVehicles(vehicles) {
      els.vehicles.textContent = "";
      if (!vehicles || vehicles.length === 0) {
        const empty = document.createElement("div");
        empty.className = "muted";
        empty.textContent = "No vehicles recorded yet. Connect Tesla and click Poll Now.";
        els.vehicles.appendChild(empty);
        return;
      }
      for (const v of vehicles) {
        const card = document.createElement("div");
        card.className = "vehicle";

        const title = document.createElement("div");
        title.style.fontWeight = "600";
        title.textContent = v.display_name || v.vin;

        const vin = document.createElement("div");
        vin.className = "muted";
        vin.textContent = v.vin;

        const soc = document.createElement("div");
        soc.className = "soc";
        soc.textContent = v.battery_level !== null && v.battery_level !== undefined ? v.battery_level + "%" : "—";

        const meta = document.createElement("div");
        meta.className = "muted";
        const parts = [
          "Car: " + (v.last_vehicle_state || "unknown"),
          "Charge: " + (v.charging_state || "—"),
        ];
        if (v.charge_limit_soc !== null && v.charge_limit_soc !== undefined) {
          parts.push("Limit: " + v.charge_limit_soc + "%");
        }
        meta.textContent = parts.join(" · ");

        const checked = document.createElement("div");
        checked.className = "muted";
        checked.style.marginTop = "6px";
        checked.textContent = "Checked: " + formatDate(v.last_checked_at) + (v.last_error ? (" (" + v.last_error + ")") : "");

        card.append(title, vin, soc, meta, checked);
        els.vehicles.appendChild(card);
      }
    }

    function renderEvents(events) {
      els.eventsBody.textContent = "";
      if (!events || events.length === 0) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 6;
        td.className = "muted";
        td.textContent = "No 100% charge events recorded yet.";
        tr.appendChild(td);
        els.eventsBody.appendChild(tr);
        return;
      }
      for (const ev of events) {
        const tr = document.createElement("tr");
        const cells = [
          formatDate(ev.reached_at),
          ev.display_name ? ev.display_name + " (" + ev.vin.slice(-6) + ")" : ev.vin,
          ev.battery_level + "%",
          ev.battery_range !== null && ev.battery_range !== undefined ? Number(ev.battery_range).toFixed(1) + " mi" : "—",
          ev.charging_state || "—",
          ev.source || "—",
        ];
        for (const text of cells) {
          const td = document.createElement("td");
          td.textContent = String(text);
          tr.appendChild(td);
        }
        els.eventsBody.appendChild(tr);
      }
    }

    async function loadDashboard() {
      const [status, eventsRes] = await Promise.all([
        apiFetch("/api/status"),
        apiFetch("/api/events?limit=100"),
      ]);

      els.loginCard.classList.add("hidden");
      els.app.classList.remove("hidden");

      if (status.auth && status.auth.connected) {
        els.authPill.textContent = "Connected";
        els.authPill.className = "pill ok";
        els.connectionSummary.textContent =
          "Region: " + status.region.toUpperCase() +
          " · Token expires: " + formatDate(status.auth.expiresAt ? new Date(status.auth.expiresAt).toISOString() : null) +
          " · Updated: " + formatDate(status.auth.updatedAt);
      } else {
        els.authPill.textContent = "Setup needed";
        els.authPill.className = "pill warn";
        els.connectionSummary.textContent =
          "Region: " + status.region.toUpperCase() + " · Not connected to Tesla yet. Click Connect Tesla.";
      }

      renderVehicles(status.vehicles);
      renderEvents(eventsRes.events);
    }

    els.tokenForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      sessionStorage.setItem(STORAGE_KEY, els.tokenInput.value.trim());
      els.tokenInput.value = "";
      try {
        await loadDashboard();
        els.loginMsg.classList.add("hidden");
      } catch (err) {
        showMessage(els.loginMsg, err.message, true);
      }
    });

    els.btnRefresh.addEventListener("click", async () => {
      try {
        await loadDashboard();
        showMessage(els.actionMsg, "Refreshed.", false);
      } catch (err) {
        showMessage(els.actionMsg, err.message, true);
      }
    });

    els.btnPoll.addEventListener("click", async () => {
      els.btnPoll.disabled = true;
      try {
        const res = await apiFetch("/api/poll", { method: "POST" });
        await loadDashboard();
        showMessage(els.actionMsg, "Poll status: " + res.status + " (" + (res.vehicles ? res.vehicles.length : 0) + " vehicle(s)).", false);
      } catch (err) {
        showMessage(els.actionMsg, err.message, true);
      } finally {
        els.btnPoll.disabled = false;
      }
    });

    function formatAttributeValue(value) {
      if (value === null) return "null";
      if (value === undefined) return "—";
      if (typeof value === "object") {
        try {
          return JSON.stringify(value);
        } catch {
          return String(value);
        }
      }
      return String(value);
    }

    function renderChargeStateInspection(res) {
      els.chargeStateCard.classList.remove("hidden");
      els.chargeStateMeta.textContent = "Retrieved at " + formatDate(res.checkedAt);
      els.chargeStateContent.textContent = "";

      if (res.status === "not_authenticated") {
        const msg = document.createElement("div");
        msg.className = "muted";
        msg.textContent = "Not connected to Tesla yet. Click Connect Tesla first.";
        els.chargeStateContent.appendChild(msg);
        return;
      }

      if (!res.vehicles || res.vehicles.length === 0) {
        const msg = document.createElement("div");
        msg.className = "muted";
        msg.textContent = "No matching vehicles returned by Tesla.";
        els.chargeStateContent.appendChild(msg);
        return;
      }

      for (const v of res.vehicles) {
        const section = document.createElement("div");
        section.className = "charge-state-vehicle";

        const header = document.createElement("div");
        header.className = "charge-state-header";

        const title = document.createElement("div");
        title.style.fontWeight = "600";
        title.textContent = (v.displayName || v.vin) + " (" + v.vin + ")";

        const pill = document.createElement("span");
        pill.className = "pill" + (v.vehicleState === "online" ? " ok" : " warn");
        pill.textContent = v.vehicleState || "unknown";

        header.append(title, pill);
        section.appendChild(header);

        if (v.error) {
          const errDiv = document.createElement("div");
          errDiv.className = "status-msg err";
          errDiv.textContent = "Error retrieving charge_state: " + v.error;
          section.appendChild(errDiv);
          els.chargeStateContent.appendChild(section);
          continue;
        }

        if (v.skippedReason) {
          const skipDiv = document.createElement("div");
          skipDiv.className = "muted";
          skipDiv.textContent = "Skipped without waking vehicle (" + v.skippedReason + ").";
          section.appendChild(skipDiv);
          els.chargeStateContent.appendChild(section);
          continue;
        }

        const wrap = document.createElement("div");
        wrap.className = "table-wrap";

        const table = document.createElement("table");
        const thead = document.createElement("thead");
        const headRow = document.createElement("tr");
        for (const label of ["Attribute", "Value", "Description"]) {
          const th = document.createElement("th");
          th.textContent = label;
          headRow.appendChild(th);
        }
        thead.appendChild(headRow);

        const tbody = document.createElement("tbody");
        for (const attr of v.attributes || []) {
          const tr = document.createElement("tr");

          const tdKey = document.createElement("td");
          const code = document.createElement("code");
          code.textContent = attr.key;
          tdKey.appendChild(code);

          const tdVal = document.createElement("td");
          tdVal.textContent = formatAttributeValue(attr.value);

          const tdDesc = document.createElement("td");
          tdDesc.className = "muted";
          tdDesc.textContent = attr.description || "";

          tr.append(tdKey, tdVal, tdDesc);
          tbody.appendChild(tr);
        }

        table.append(thead, tbody);
        wrap.appendChild(table);
        section.appendChild(wrap);
        els.chargeStateContent.appendChild(section);
      }
    }

    els.btnChargeState.addEventListener("click", async () => {
      els.btnChargeState.disabled = true;
      try {
        const res = await apiFetch("/api/charge-state", { method: "POST" });
        renderChargeStateInspection(res);
        const totalAttrs = (res.vehicles || []).reduce((sum, v) => sum + (v.attributes ? v.attributes.length : 0), 0);
        showMessage(
          els.actionMsg,
          "Charge state status: " + res.status + " (" + totalAttrs + " attribute(s) retrieved).",
          false,
        );
      } catch (err) {
        showMessage(els.actionMsg, err.message, true);
      } finally {
        els.btnChargeState.disabled = false;
      }
    });

    els.btnHideChargeState.addEventListener("click", () => {
      els.chargeStateCard.classList.add("hidden");
    });

    els.btnConnect.addEventListener("click", async () => {
      try {
        const res = await apiFetch("/api/auth/start", { method: "POST" });
        window.location.href = res.authorizeUrl;
      } catch (err) {
        showMessage(els.actionMsg, err.message, true);
      }
    });

    els.btnRegister.addEventListener("click", async () => {
      els.btnRegister.disabled = true;
      try {
        await apiFetch("/admin/register-partner", { method: "POST" });
        showMessage(els.actionMsg, "Partner domain registered successfully with Tesla.", false);
      } catch (err) {
        showMessage(els.actionMsg, err.message, true);
      } finally {
        els.btnRegister.disabled = false;
      }
    });

    els.btnLock.addEventListener("click", () => {
      sessionStorage.removeItem(STORAGE_KEY);
      els.app.classList.add("hidden");
      els.loginCard.classList.remove("hidden");
      els.authPill.textContent = "Locked";
      els.authPill.className = "pill";
    });

    if (getToken()) {
      loadDashboard().catch(() => {
        els.app.classList.add("hidden");
        els.loginCard.classList.remove("hidden");
      });
    }
  </script>
</body>
</html>`;
}
