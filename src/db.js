// Database layer: SQLite through Node's built-in `node:sqlite`
// (available in Node >= 22.5, tested on Node 24) — no native npm packages.
//
// All SQL lives in this repository class. Route handlers never build SQL,
// so swapping SQLite for Postgres later means reimplementing this one
// class against the same method interface (see README "Postgres path").

import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { computeNextFollowUp, TERMINAL_STATUSES } from "./followup.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS leads (
  id                TEXT PRIMARY KEY,
  owner_id          TEXT NOT NULL REFERENCES users(id),
  name              TEXT NOT NULL,
  business_name     TEXT,
  email             TEXT,
  phone             TEXT,
  source            TEXT NOT NULL DEFAULT 'other',
  interest          TEXT,
  notes             TEXT,
  status            TEXT NOT NULL DEFAULT 'new'
                    CHECK (status IN ('new','contacted','qualified','proposal','won','lost')),
  follow_up_count   INTEGER NOT NULL DEFAULT 0,
  last_contacted_at TEXT,
  next_follow_up_at TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_leads_owner   ON leads(owner_id);
CREATE INDEX IF NOT EXISTS idx_leads_status  ON leads(status);
CREATE INDEX IF NOT EXISTS idx_leads_due     ON leads(next_follow_up_at);
`;

function rowToLead(row) {
  if (!row) return null;
  return {
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    businessName: row.business_name,
    email: row.email,
    phone: row.phone,
    source: row.source,
    interest: row.interest,
    notes: row.notes,
    status: row.status,
    followUpCount: row.follow_up_count,
    lastContactedAt: row.last_contacted_at,
    nextFollowUpAt: row.next_follow_up_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToUser(row) {
  if (!row) return null;
  // password_hash is deliberately never exposed outside this module's
  // credential lookup.
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    createdAt: row.created_at,
  };
}

export class CrmRepository {
  #db;

  /** @param {string} dbPath  File path, or ":memory:" for tests. */
  constructor(dbPath = ":memory:") {
    if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
    this.#db = new DatabaseSync(dbPath);
    this.#db.exec("PRAGMA foreign_keys = ON;");
    if (dbPath !== ":memory:") this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec(SCHEMA);
  }

  close() {
    this.#db.close();
  }

  // ---- users -----------------------------------------------------------

  createUser({ name, email, passwordHash, role = "member" }, now = new Date()) {
    const user = {
      id: randomUUID(),
      name,
      email: email.toLowerCase(),
      role,
      createdAt: now.toISOString(),
    };
    this.#db
      .prepare(
        "INSERT INTO users (id, name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(user.id, user.name, user.email, passwordHash, user.role, user.createdAt);
    return user;
  }

  getUserById(id) {
    return rowToUser(this.#db.prepare("SELECT * FROM users WHERE id = ?").get(id));
  }

  /** Includes the password hash — for the login check only. */
  getCredentialsByEmail(email) {
    const row = this.#db
      .prepare("SELECT * FROM users WHERE email = ?")
      .get(String(email).toLowerCase());
    if (!row) return null;
    return { user: rowToUser(row), passwordHash: row.password_hash };
  }

  listUsers() {
    return this.#db
      .prepare("SELECT * FROM users ORDER BY created_at ASC")
      .all()
      .map(rowToUser);
  }

  countUsers() {
    return this.#db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
  }

  // ---- leads -----------------------------------------------------------

  createLead(ownerId, fields, now = new Date()) {
    const status = fields.status ?? "new";
    const lead = {
      id: randomUUID(),
      ownerId,
      name: fields.name,
      businessName: fields.businessName ?? null,
      email: fields.email ?? null,
      phone: fields.phone ?? null,
      source: fields.source ?? "other",
      interest: fields.interest ?? null,
      notes: fields.notes ?? null,
      status,
      followUpCount: 0,
      lastContactedAt: null,
      nextFollowUpAt:
        fields.nextFollowUpAt !== undefined
          ? fields.nextFollowUpAt
          : computeNextFollowUp(status, now),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    this.#db
      .prepare(
        `INSERT INTO leads (id, owner_id, name, business_name, email, phone, source,
           interest, notes, status, follow_up_count, last_contacted_at,
           next_follow_up_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        lead.id, lead.ownerId, lead.name, lead.businessName, lead.email, lead.phone,
        lead.source, lead.interest, lead.notes, lead.status, lead.followUpCount,
        lead.lastContactedAt, lead.nextFollowUpAt, lead.createdAt, lead.updatedAt,
      );
    return lead;
  }

  getLead(id) {
    return rowToLead(this.#db.prepare("SELECT * FROM leads WHERE id = ?").get(id));
  }

  /**
   * Filtered, paginated lead list.
   * @param {object} opts
   * @param {string|null} opts.ownerId  Restrict to one owner (member scope); null = all (admin).
   * @param {string} [opts.status]
   * @param {string} [opts.q]           Case-insensitive substring over name/business/email/interest.
   * @param {Date}   [opts.dueAsOf]     Only leads due at/before this time.
   * @param {number} [opts.page]        1-based.
   * @param {number} [opts.limit]
   */
  listLeads({ ownerId = null, status, q, dueAsOf, page = 1, limit = 20 } = {}) {
    const where = [];
    const params = [];
    if (ownerId) { where.push("owner_id = ?"); params.push(ownerId); }
    if (status) { where.push("status = ?"); params.push(status); }
    if (dueAsOf) {
      where.push("status NOT IN ('won','lost') AND next_follow_up_at IS NOT NULL AND next_follow_up_at <= ?");
      params.push(dueAsOf.toISOString());
    }
    if (q) {
      where.push("(LOWER(name) LIKE ? OR LOWER(COALESCE(business_name,'')) LIKE ? OR LOWER(COALESCE(email,'')) LIKE ? OR LOWER(COALESCE(interest,'')) LIKE ?)");
      const like = `%${q.toLowerCase()}%`;
      params.push(like, like, like, like);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = this.#db
      .prepare(`SELECT COUNT(*) AS n FROM leads ${clause}`)
      .get(...params).n;
    const rows = this.#db
      .prepare(
        `SELECT * FROM leads ${clause}
         ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, (page - 1) * limit);
    return {
      leads: rows.map(rowToLead),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  updateLead(id, fields, now = new Date()) {
    const lead = this.getLead(id);
    if (!lead) return null;
    const merged = { ...lead, ...fields };
    // Entering a terminal stage cancels the pending follow-up unless the
    // caller explicitly scheduled a new one in the same request.
    if (
      fields.status !== undefined &&
      TERMINAL_STATUSES.has(merged.status) &&
      fields.nextFollowUpAt === undefined
    ) {
      merged.nextFollowUpAt = null;
    }
    merged.updatedAt = now.toISOString();
    this.#db
      .prepare(
        `UPDATE leads SET name=?, business_name=?, email=?, phone=?, source=?,
           interest=?, notes=?, status=?, next_follow_up_at=?, updated_at=?
         WHERE id=?`,
      )
      .run(
        merged.name, merged.businessName, merged.email, merged.phone, merged.source,
        merged.interest, merged.notes, merged.status, merged.nextFollowUpAt,
        merged.updatedAt, id,
      );
    return this.getLead(id);
  }

  /** Stamp a contact, promote new -> contacted, schedule the next follow-up. */
  recordFollowUp(id, now = new Date()) {
    const lead = this.getLead(id);
    if (!lead || TERMINAL_STATUSES.has(lead.status)) return lead;
    const status = lead.status === "new" ? "contacted" : lead.status;
    this.#db
      .prepare(
        `UPDATE leads SET status=?, follow_up_count=follow_up_count+1,
           last_contacted_at=?, next_follow_up_at=?, updated_at=? WHERE id=?`,
      )
      .run(status, now.toISOString(), computeNextFollowUp(status, now), now.toISOString(), id);
    return this.getLead(id);
  }

  deleteLead(id) {
    return this.#db.prepare("DELETE FROM leads WHERE id = ?").run(id).changes > 0;
  }

  countLeads() {
    return this.#db.prepare("SELECT COUNT(*) AS n FROM leads").get().n;
  }

  stats(ownerId, asOf = new Date()) {
    const scope = ownerId ? "WHERE owner_id = ?" : "";
    const params = ownerId ? [ownerId] : [];
    const rows = this.#db
      .prepare(`SELECT status, COUNT(*) AS n FROM leads ${scope} GROUP BY status`)
      .all(...params);
    const byStatus = { new: 0, contacted: 0, qualified: 0, proposal: 0, won: 0, lost: 0 };
    let total = 0;
    for (const row of rows) { byStatus[row.status] = row.n; total += row.n; }
    const dueNow = this.listLeads({ ownerId, dueAsOf: asOf, page: 1, limit: 1 }).pagination.total;
    return { total, byStatus, dueNow, asOf: asOf.toISOString() };
  }
}
