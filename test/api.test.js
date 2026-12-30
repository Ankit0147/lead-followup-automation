import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { CrmRepository } from "../src/db.js";
import { seedDemo, DEMO_USERS } from "../src/seed.js";

let server;
let base;
let adminToken;
let memberToken;

async function call(method, path, { token, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = res.status === 204 ? null : await res.json();
  return { status: res.status, data };
}

async function login(email, password) {
  const { status, data } = await call("POST", "/api/auth/login", { body: { email, password } });
  assert.equal(status, 200);
  return data.token;
}

before(async () => {
  const repository = new CrmRepository(":memory:");
  seedDemo(repository);
  server = createApp({ repository, jwtSecret: "test-secret" });
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const [admin, member] = DEMO_USERS;
  adminToken = await login(admin.email, admin.password);
  memberToken = await login(member.email, member.password);
});

after(() => server.close());

test("health is public; API requires a token; bad login is a generic 401", async () => {
  assert.equal((await call("GET", "/health")).status, 200);
  assert.equal((await call("GET", "/api/leads")).status, 401);
  assert.equal((await call("GET", "/api/leads", { token: "garbage" })).status, 401);
  const bad = await call("POST", "/api/auth/login", {
    body: { email: "admin@demo.local", password: "wrong-password" },
  });
  assert.equal(bad.status, 401);
  assert.equal(bad.data.error.code, "invalid_credentials");
});

test("public registration creates a member even if role=admin is sent", async () => {
  const { status, data } = await call("POST", "/api/auth/register", {
    body: {
      name: "New Person",
      email: "new-person@example.com",
      password: "long-enough-1",
      role: "admin",
    },
  });
  assert.equal(status, 201);
  assert.equal(data.user.role, "member");
  assert.ok(data.token);
  // Duplicate email conflicts.
  const dup = await call("POST", "/api/auth/register", {
    body: { name: "New Person", email: "new-person@example.com", password: "long-enough-1" },
  });
  assert.equal(dup.status, 409);
});

test("RBAC: members see only their own leads; admin sees all", async () => {
  // Seed sample leads belong to the demo member.
  const memberList = await call("GET", "/api/leads", { token: memberToken });
  assert.equal(memberList.data.pagination.total, 3);

  // Admin creates a lead owned by admin; member must not see it.
  const created = await call("POST", "/api/leads", {
    token: adminToken,
    body: { name: "Admin Only Lead", email: "admin-lead@example.com", interest: "CRM setup" },
  });
  assert.equal(created.status, 201);
  const adminLeadId = created.data.lead.id;

  const memberAfter = await call("GET", "/api/leads", { token: memberToken });
  assert.equal(memberAfter.data.pagination.total, 3);
  // Direct access by id is a 404 for the member (existence not leaked).
  assert.equal((await call("GET", `/api/leads/${adminLeadId}`, { token: memberToken })).status, 404);

  const adminList = await call("GET", "/api/leads", { token: adminToken });
  assert.equal(adminList.data.pagination.total, 4);
});

test("RBAC: user management and lead deletion are admin-only", async () => {
  assert.equal((await call("GET", "/api/users", { token: memberToken })).status, 403);
  const users = await call("GET", "/api/users", { token: adminToken });
  assert.equal(users.status, 200);
  assert.ok(users.data.users.every((u) => !("passwordHash" in u) && !("password_hash" in u)));

  const mine = await call("GET", "/api/leads", { token: memberToken });
  const ownLeadId = mine.data.leads[0].id;
  assert.equal(
    (await call("DELETE", `/api/leads/${ownLeadId}`, { token: memberToken })).status,
    403,
  );
  // Admin can delete (use a throwaway lead to keep counts stable for other tests).
  const throwaway = await call("POST", "/api/leads", {
    token: adminToken,
    body: { name: "Throwaway Lead", phone: "+91 90000 00009" },
  });
  assert.equal(
    (await call("DELETE", `/api/leads/${throwaway.data.lead.id}`, { token: adminToken })).status,
    204,
  );
});

test("lead validation and pipeline rules return 400 / 409", async () => {
  const invalid = await call("POST", "/api/leads", {
    token: memberToken,
    body: { name: "No Contact" },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.data.error.code, "validation_failed");

  const created = await call("POST", "/api/leads", {
    token: memberToken,
    body: { name: "Pipeline Lead", email: "pipeline@example.com" },
  });
  const id = created.data.lead.id;
  assert.equal(created.data.lead.status, "new");
  assert.ok(created.data.lead.nextFollowUpAt); // scheduled automatically

  const skip = await call("PATCH", `/api/leads/${id}`, {
    token: memberToken,
    body: { status: "won" },
  });
  assert.equal(skip.status, 409);
  assert.equal(skip.data.error.code, "invalid_transition");

  const ok = await call("PATCH", `/api/leads/${id}`, {
    token: memberToken,
    body: { status: "contacted" },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.lead.status, "contacted");
});

test("pagination and filtering: page/limit, status, search", async () => {
  for (let i = 1; i <= 5; i += 1) {
    await call("POST", "/api/leads", {
      token: memberToken,
      body: { name: `Paged Lead ${i}`, email: `paged${i}@example.com`, interest: "Pagination demo" },
    });
  }
  const page1 = await call("GET", "/api/leads?limit=2&page=1", { token: memberToken });
  assert.equal(page1.data.leads.length, 2);
  assert.ok(page1.data.pagination.total >= 8);
  assert.equal(page1.data.pagination.totalPages, Math.ceil(page1.data.pagination.total / 2));

  const page2 = await call("GET", "/api/leads?limit=2&page=2", { token: memberToken });
  assert.notEqual(page2.data.leads[0].id, page1.data.leads[0].id);

  const searched = await call("GET", "/api/leads?q=pagination%20demo", { token: memberToken });
  assert.equal(searched.data.pagination.total, 5);

  const badPaging = await call("GET", "/api/leads?limit=0", { token: memberToken });
  assert.equal(badPaging.status, 400);
});

test("follow-up flow: due list, mark contacted reschedules, template is text-only", async () => {
  // One seeded sample lead is scheduled in the past, so it is due.
  const due = await call("GET", "/api/follow-ups/due", { token: memberToken });
  assert.ok(due.data.pagination.total >= 1);
  const dueLead = due.data.leads[0];

  const contacted = await call("POST", `/api/leads/${dueLead.id}/follow-up`, {
    token: memberToken,
    body: {},
  });
  assert.equal(contacted.status, 200);
  assert.equal(contacted.data.lead.followUpCount, dueLead.followUpCount + 1);
  assert.ok(new Date(contacted.data.lead.nextFollowUpAt) > new Date());

  const template = await call(
    "GET",
    `/api/leads/${dueLead.id}/message-template?type=followup&channel=email&senderName=Ankit`,
    { token: memberToken },
  );
  assert.equal(template.status, 200);
  assert.match(template.data.message.body, /Ankit/);
  assert.match(template.data.message.note, /nothing has been sent/);

  const stats = await call("GET", "/api/stats", { token: memberToken });
  assert.equal(stats.status, 200);
  assert.ok(stats.data.total >= 8);
  assert.ok("byStatus" in stats.data);
});

test("unknown routes and malformed JSON get clean errors", async () => {
  assert.equal((await call("GET", "/api/nope", { token: adminToken })).status, 404);
  const res = await fetch(`${base}/api/leads`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
    body: "{not json",
  });
  assert.equal(res.status, 400);
});
