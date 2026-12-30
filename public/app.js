// Minimal static frontend (vanilla JS, no build step) talking to the REST
// API on the same origin. The JWT is kept in localStorage for this demo;
// a production app would prefer an httpOnly cookie + CSRF protection.

const $ = (id) => document.getElementById(id);
const STATUSES = ["new", "contacted", "qualified", "proposal", "won", "lost"];

let token = localStorage.getItem("crm_token");
let me = null;

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {}),
    },
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data?.error?.details?.join("; ");
    throw new Error(detail || data?.error?.message || `Request failed (${res.status})`);
  }
  return data;
}

function show(view) {
  $("login-view").classList.toggle("hidden", view !== "login");
  $("app-view").classList.toggle("hidden", view !== "app");
  $("session").classList.toggle("hidden", view !== "app");
}

async function loadLeads() {
  const params = new URLSearchParams({ page: "1", limit: "50" });
  const q = $("search").value.trim();
  const status = $("status-filter").value;
  if (q) params.set("q", q);
  if (status) params.set("status", status);
  if ($("due-only").checked) params.set("due", "true");

  const [{ leads, pagination }, stats] = await Promise.all([
    api(`/api/leads?${params}`),
    api("/api/stats"),
  ]);
  $("stats").textContent =
    `${stats.total} lead(s) in your scope · ${stats.dueNow} due for follow-up now · ` +
    `showing ${leads.length} of ${pagination.total} matching`;

  const now = Date.now();
  $("leads-body").innerHTML = leads.map((lead) => {
    const due = lead.nextFollowUpAt && new Date(lead.nextFollowUpAt).getTime() <= now
      && !["won", "lost"].includes(lead.status);
    const next = lead.nextFollowUpAt
      ? new Date(lead.nextFollowUpAt).toLocaleString()
      : "—";
    const options = STATUSES.map(
      (s) => `<option ${s === lead.status ? "selected" : ""}>${s}</option>`,
    ).join("");
    return `<tr>
      <td>${escapeHtml(lead.name)}<br><span class="muted">${escapeHtml(lead.email ?? lead.phone ?? "")}</span></td>
      <td>${escapeHtml(lead.businessName ?? "—")}</td>
      <td>${escapeHtml(lead.interest ?? "—")}</td>
      <td><span class="badge">${escapeHtml(lead.status)}</span></td>
      <td class="${due ? "due" : ""}">${escapeHtml(next)}${due ? " (due)" : ""}</td>
      <td><div class="actions">
        <select data-action="status" data-id="${lead.id}" aria-label="Change status">${options}</select>
        <button type="button" class="secondary" data-action="followup" data-id="${lead.id}">Mark contacted</button>
        <button type="button" class="secondary" data-action="template" data-id="${lead.id}">Message</button>
        ${me?.role === "admin" ? `<button type="button" class="secondary" data-action="delete" data-id="${lead.id}">Delete</button>` : ""}
      </div></td>
    </tr>`;
  }).join("");
  $("leads-empty").classList.toggle("hidden", leads.length > 0);
}

async function enterApp() {
  const { user } = await api("/api/auth/me");
  me = user;
  $("whoami").textContent = `${user.name} (${user.role})`;
  show("app");
  await loadLeads();
}

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("login-error").textContent = "";
  try {
    const data = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        email: $("login-email").value,
        password: $("login-password").value,
      }),
    });
    token = data.token;
    localStorage.setItem("crm_token", token);
    await enterApp();
  } catch (err) {
    $("login-error").textContent = err.message;
  }
});

$("logout").addEventListener("click", () => {
  token = null;
  me = null;
  localStorage.removeItem("crm_token");
  show("login");
});

$("create-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("create-error").textContent = "";
  const payload = {
    name: $("lead-name").value,
    businessName: $("lead-business").value || undefined,
    email: $("lead-email").value || undefined,
    phone: $("lead-phone").value || undefined,
    interest: $("lead-interest").value || undefined,
    source: $("lead-source").value,
  };
  try {
    await api("/api/leads", { method: "POST", body: JSON.stringify(payload) });
    event.target.reset();
    await loadLeads();
  } catch (err) {
    $("create-error").textContent = err.message;
  }
});

$("refresh").addEventListener("click", () => loadLeads().catch(alert));
$("search").addEventListener("input", () => loadLeads().catch(() => {}));
$("status-filter").addEventListener("change", () => loadLeads().catch(alert));
$("due-only").addEventListener("change", () => loadLeads().catch(alert));
$("template-close").addEventListener("click", () => $("template-card").classList.add("hidden"));

$("leads-body").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const { action, id } = button.dataset;
  try {
    if (action === "followup") {
      await api(`/api/leads/${id}/follow-up`, { method: "POST", body: "{}" });
      await loadLeads();
    } else if (action === "delete") {
      if (!confirm("Delete this lead?")) return;
      await api(`/api/leads/${id}`, { method: "DELETE" });
      await loadLeads();
    } else if (action === "template") {
      const { message } = await api(
        `/api/leads/${id}/message-template?type=followup&channel=whatsapp`,
      );
      $("template-body").textContent = message.body;
      $("template-card").classList.remove("hidden");
    }
  } catch (err) {
    alert(err.message);
  }
});

$("leads-body").addEventListener("change", async (event) => {
  const select = event.target.closest("select[data-action='status']");
  if (!select) return;
  try {
    await api(`/api/leads/${select.dataset.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: select.value }),
    });
    await loadLeads();
  } catch (err) {
    alert(err.message);
    await loadLeads();
  }
});

if (token) {
  enterApp().catch(() => {
    localStorage.removeItem("crm_token");
    token = null;
    show("login");
  });
} else {
  show("login");
}
