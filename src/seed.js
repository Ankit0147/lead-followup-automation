// Demo seed data — SAMPLE ONLY.
//
// These accounts and leads exist so a reviewer can run the project and log
// in immediately. The credentials below are public demo credentials, not
// real secrets; disable seeding with SEED_DEMO=false and never reuse these
// passwords anywhere real.

import { hashPassword } from "./auth.js";

export const DEMO_USERS = [
  { name: "Demo Admin", email: "admin@demo.local", password: "DemoAdmin123!", role: "admin" },
  { name: "Demo Member", email: "member@demo.local", password: "DemoMember123!", role: "member" },
];

// Invented sample leads (not real people or businesses).
const SAMPLE_LEADS = [
  {
    name: "Sample Lead One",
    businessName: "Example Bakery (sample)",
    email: "sample-one@example.com",
    phone: "+91 90000 00001",
    source: "website",
    interest: "Online ordering page",
    notes: "Sample note: asked about pricing on the demo form.",
  },
  {
    name: "Sample Lead Two",
    businessName: "Example Salon (sample)",
    email: "sample-two@example.com",
    phone: "+91 90000 00002",
    source: "referral",
    interest: "Appointment reminders",
    notes: "Sample note: prefers WhatsApp messages.",
  },
  {
    name: "Sample Lead Three",
    businessName: "Example Coaching Centre (sample)",
    email: "sample-three@example.com",
    source: "walk-in",
    interest: "Enquiry follow-up",
    notes: "Sample note: wants a callback next week.",
    // Scheduled in the past so the "due follow-ups" view has a demo entry.
    nextFollowUpAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
  },
];

/** Idempotent: safe to call on every boot. */
export function seedDemo(repo) {
  const users = {};
  for (const demo of DEMO_USERS) {
    const existing = repo.getCredentialsByEmail(demo.email);
    users[demo.role] = existing
      ? existing.user
      : repo.createUser({
          name: demo.name,
          email: demo.email,
          passwordHash: hashPassword(demo.password),
          role: demo.role,
        });
  }
  if (repo.countLeads() === 0) {
    for (const lead of SAMPLE_LEADS) repo.createLead(users.member.id, lead);
  }
  return users;
}
