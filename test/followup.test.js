import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canTransition,
  computeNextFollowUp,
  dueLeads,
  isDue,
} from "../src/followup.js";
import { generateMessage } from "../src/templates.js";
import { validateLead, validateUserInput } from "../src/validation.js";

test("pipeline transitions: forward moves allowed, skipping backwards rejected", () => {
  assert.equal(canTransition("new", "contacted"), true);
  assert.equal(canTransition("proposal", "won"), true);
  assert.equal(canTransition("new", "won"), false);
  assert.equal(canTransition("won", "new"), false);
  assert.equal(canTransition("lost", "new"), true); // reopen
  assert.equal(canTransition("qualified", "qualified"), true); // no-op edit
});

test("follow-up cadence: per-status delay, terminal statuses get none", () => {
  const from = new Date("2026-01-01T00:00:00.000Z");
  assert.equal(computeNextFollowUp("new", from), "2026-01-02T00:00:00.000Z");
  assert.equal(computeNextFollowUp("qualified", from), "2026-01-04T00:00:00.000Z");
  assert.equal(computeNextFollowUp("won", from), null);
  assert.equal(computeNextFollowUp("lost", from), null);
});

test("due logic: open + scheduled time reached; terminal never due", () => {
  const asOf = new Date("2026-01-10T00:00:00.000Z");
  const due = { status: "contacted", nextFollowUpAt: "2026-01-09T00:00:00.000Z" };
  const future = { status: "contacted", nextFollowUpAt: "2026-01-11T00:00:00.000Z" };
  const won = { status: "won", nextFollowUpAt: "2026-01-01T00:00:00.000Z" };
  assert.equal(isDue(due, asOf), true);
  assert.equal(isDue(future, asOf), false);
  assert.equal(isDue(won, asOf), false);
  assert.deepEqual(dueLeads([future, won, due], asOf), [due]);
});

test("message template: personalised text, channel shapes, sends nothing", () => {
  const lead = { name: "Sample Lead", businessName: "Example Bakery (sample)", interest: "Online ordering" };
  const wa = generateMessage(lead, { type: "followup", channel: "whatsapp", senderName: "Ankit" });
  assert.match(wa.body, /Hi Sample/);
  assert.match(wa.body, /Online ordering/);
  assert.equal(wa.subject, null);
  assert.match(wa.note, /nothing has been sent/);

  const email = generateMessage(lead, { type: "initial", channel: "email" });
  assert.match(email.subject, /Thanks for your enquiry/);
  assert.match(email.body, /\[Your Name\]/); // placeholder when sender unknown
});

test("validation: lead needs a name and a contact channel; user role cannot self-escalate", () => {
  assert.ok(validateLead({ name: "A" }).errors.length >= 2);
  assert.deepEqual(
    validateLead({ name: "Valid Name", email: "a@example.com" }).errors,
    [],
  );
  assert.ok(validateLead({ name: "Valid Name", email: "not-an-email" }).errors.length > 0);

  const pub = validateUserInput(
    { name: "Eve Example", email: "eve@example.com", password: "long-enough-1", role: "admin" },
    { allowRole: false },
  );
  assert.equal(pub.value.role, "member");
});
