# Lead Follow-up Automation — Small-Business CRM

A full-stack lead-management CRM for small businesses that lose enquiries
because nobody follows up on time. It captures leads, moves them through a
status pipeline, schedules the next follow-up automatically, surfaces what
is due today, and generates ready-to-review follow-up message text.

Built with **Node.js only — zero npm dependencies**. The REST API, JWT
authentication, password hashing, SQLite database access, tests, and the
static frontend all run on the Node.js standard library
(`node:http`, `node:crypto`, `node:sqlite`, `node:test`), so it installs
and runs offline with nothing to download.

> **Honest scope:** this is a portfolio-grade, single-instance app.
> Storage is real SQL (SQLite via Node's built-in `node:sqlite`), auth is
> real JWT + scrypt, and the frontend is a deliberately small static
> HTML/CSS/JS client (no React, no build step — the API is
> frontend-agnostic, so a React client can replace it without backend
> changes). Message templates generate text only; nothing is ever sent.
> All seeded users/leads are labelled sample data, not real customers.

## Features

- **JWT authentication** — HS256 tokens implemented directly on
  `node:crypto` (algorithm pinned, constant-time signature check, expiry
  enforced). Passwords hashed with **scrypt** + per-user salt; plaintext
  is never stored.
- **Role-based access (admin / member)** — members only ever see and edit
  their own leads (another member's lead returns `404`, so its existence
  isn't leaked); admins see all leads, manage users, and are the only
  role that can delete leads. Public registration can never create an
  admin, even if `role: "admin"` is sent.
- **Lead pipeline** — `new → contacted → qualified → proposal → won`,
  with `lost` reachable from any open stage and reopening supported.
  Invalid transitions (e.g. `new → won`) return `409`.
- **Follow-up scheduling** — each stage has a cadence (new: 1 day,
  contacted: 2, qualified: 3, proposal: 2). Creating a lead or marking
  one contacted schedules the next follow-up automatically; terminal
  stages cancel it. `GET /api/follow-ups/due` lists what's due now.
- **Filtering, search, pagination** — by status, due-only, and free-text
  search over name/business/email/interest, with `page`/`limit`
  (max 100) and pagination metadata, all pushed down into SQL.
- **Message-template generation** — initial / follow-up / reminder text
  shaped for WhatsApp, email (with subject), or SMS. **Text only —
  the app sends nothing**; the owner reviews and sends it themselves.
- **Validation & consistent errors** — every payload is validated;
  errors share one shape: `{ "error": { "code", "message", "details?" } }`
  with correct status codes (`400/401/403/404/405/409/413`).
- **Static frontend** — login, lead list with search/filter/due toggle,
  create-lead form, status changes, mark-contacted, and template preview,
  served by the API itself.
- **Docker + CI** — a `Dockerfile` (non-root, healthcheck, data volume)
  and a GitHub Actions workflow that runs the test suite and a live
  server smoke check on every push/PR.

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node.js ≥ 22.5 (tested on 24) | Built-in SQLite + test runner |
| API | `node:http`, hand-rolled router | Zero dependencies; routing/auth logic is explicit |
| Auth | JWT HS256 + scrypt via `node:crypto` | No auth library needed; primitives are auditable |
| Database | SQLite via `node:sqlite`, repository layer | Real SQL, indexes, FKs; single-file, zero setup |
| Frontend | Static HTML/CSS/vanilla JS | No build tooling; API stays frontend-agnostic |
| Tests | `node:test` + `fetch` integration tests | Runs offline, no test framework install |
| Delivery | Docker, GitHub Actions | Reproducible run + CI gate |

## Architecture

```mermaid
flowchart LR
  Browser["Static frontend<br/>(public/)"] -->|Bearer JWT| API
  Client["curl / any HTTP client"] -->|Bearer JWT| API
  subgraph API["Node.js API (src/)"]
    App["app.js<br/>routing · auth · RBAC"]
    Auth["auth.js<br/>scrypt · JWT HS256"]
    Domain["followup.js · templates.js<br/>validation.js"]
    Repo["db.js<br/>repository (all SQL)"]
    App --> Auth
    App --> Domain
    App --> Repo
  end
  Repo --> DB[("SQLite<br/>users · leads")]
```

Request flow: route → authenticate (verify JWT) → authorise (role +
ownership scope) → validate → domain rules (pipeline/cadence) →
repository (parameterised SQL) → JSON response. Route handlers never
build SQL; all queries live in `src/db.js`.

## Quick start

Requires Node.js ≥ 22.5 (24 recommended). No `npm install` — there are
no dependencies.

```bash
git clone <this-repo>
cd lead-followup-automation
npm start
# -> http://localhost:3000  (frontend + API)
```

On first boot it creates `data/crm.sqlite` and seeds demo data
(disable with `SEED_DEMO=false`).

### Demo accounts (sample data only)

| Role | Email | Password |
|---|---|---|
| admin | `admin@demo.local` | `DemoAdmin123!` |
| member | `member@demo.local` | `DemoMember123!` |

These are public demo credentials for local review — never reuse them,
and set `SEED_DEMO=false` for any real deployment.

### Configuration

Environment variables (see `.env.example`; the app reads `process.env`
directly and does not auto-load a `.env` file):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Listen port |
| `DB_PATH` | `data/crm.sqlite` | SQLite file (`:memory:` for ephemeral) |
| `JWT_SECRET` | dev-only fallback + warning | JWT signing secret; **required** when `NODE_ENV=production` |
| `SEED_DEMO` | `true` | Seed demo users/sample leads |
| `NODE_ENV` | — | `production` refuses to start without `JWT_SECRET` |

### Docker

```bash
docker build -t lead-followup-automation .
docker run -p 3000:3000 \
  -e JWT_SECRET="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" \
  lead-followup-automation
```

### Tests

```bash
npm test   # node --test — unit + full HTTP integration tests, in-memory DB
```

## API reference

All `/api/*` routes except `auth/register` and `auth/login` require
`Authorization: Bearer <token>`.

| Method | Route | Role | Description |
|---|---|---|---|
| GET | `/health` | public | Liveness check |
| POST | `/api/auth/register` | public | Register (always creates a **member**) → `{user, token}` |
| POST | `/api/auth/login` | public | Log in → `{user, token}` |
| GET | `/api/auth/me` | any | Current user |
| GET | `/api/users` | admin | List users |
| POST | `/api/users` | admin | Create user (may set `role`) |
| GET | `/api/leads` | any | List leads (member: own only). Query: `status`, `q`, `due=true`, `asOf`, `page`, `limit` |
| POST | `/api/leads` | any | Create lead (admin may pass `ownerId` to assign) |
| GET | `/api/leads/:id` | owner/admin | Get one lead |
| PATCH | `/api/leads/:id` | owner/admin | Update fields / move pipeline stage |
| DELETE | `/api/leads/:id` | admin | Delete lead (`204`) |
| POST | `/api/leads/:id/follow-up` | owner/admin | Mark contacted; reschedules next follow-up |
| GET | `/api/leads/:id/message-template` | owner/admin | Generate message text. Query: `type=initial\|followup\|reminder`, `channel=whatsapp\|email\|sms`, `senderName`, `senderBusiness` |
| GET | `/api/follow-ups/due` | any | Leads due at/before `asOf` (default: now), paginated |
| GET | `/api/stats` | any | Totals, counts by status, due-now count (scoped by role) |

Lead fields: `name` (required), at least one of `email`/`phone`,
`businessName`, `source` (`website|referral|walk-in|phone|social|other`),
`interest`, `notes`, `status`, `nextFollowUpAt` (optional override).

### curl examples

```bash
# Log in as the demo admin and capture the token
TOKEN=$(curl -s -X POST http://localhost:3000/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"admin@demo.local","password":"DemoAdmin123!"}' \
  | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).token))')

# Create a lead
curl -s -X POST http://localhost:3000/api/leads \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"Sample Lead","businessName":"Example Bakery (sample)",
       "email":"sample@example.com","source":"website",
       "interest":"Online ordering page"}'

# List due follow-ups, page 1
curl -s "http://localhost:3000/api/follow-ups/due?page=1&limit=10" \
  -H "authorization: Bearer $TOKEN"

# Search + filter
curl -s "http://localhost:3000/api/leads?status=new&q=bakery" \
  -H "authorization: Bearer $TOKEN"

# Generate (not send) a follow-up message
curl -s "http://localhost:3000/api/leads/<lead-id>/message-template?type=followup&channel=whatsapp&senderName=Ankit" \
  -H "authorization: Bearer $TOKEN"
```

## Database schema

```sql
CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,          -- scrypt$salt$hash, never plaintext
  role          TEXT NOT NULL CHECK (role IN ('admin','member')),
  created_at    TEXT NOT NULL           -- ISO 8601 UTC
);

CREATE TABLE leads (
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
-- Indexes: leads(owner_id), leads(status), leads(next_follow_up_at)
```

All queries are parameterised (no string-built SQL with user input);
filtering, search, due-selection, and pagination happen in SQL, not in
memory.

### Postgres migration path

SQLite fits a single-instance deployment. Because every query is isolated
in the `CrmRepository` class (`src/db.js`) behind a small method
interface (`createLead`, `listLeads`, `stats`, …), moving to Postgres
means reimplementing that one class with a Postgres client: the schema
above translates directly (`TEXT` ids/timestamps can become `uuid` /
`timestamptz`), `?` placeholders become `$1…$n`, and `LIKE` search can
upgrade to `ILIKE` or full-text search. Routes, auth, and domain logic
would not change. This migration is designed for, not yet done.

## Design decisions

- **Zero dependencies, on purpose.** Everything runs on the Node standard
  library, so the project clones and runs offline with no install step
  and no supply-chain surface. The trade-off is hand-rolled routing and
  JWT code — kept small, explicit, and covered by tests (tampered
  tokens, wrong secret, expiry, algorithm pinning).
- **SQLite, honestly scoped.** Real SQL with constraints and indexes,
  ideal for one small-business instance. It is not a multi-writer
  clustered database; the repository layer is the seam for Postgres.
- **RBAC by ownership, not just role.** Members are scoped to
  `owner_id = self` in SQL; cross-member access returns `404` rather
  than `403` to avoid leaking existence. Deletion and user management
  are admin-only.
- **No message sending.** Templates produce reviewable text only. Wiring
  WhatsApp/email sending would need provider accounts, consent handling,
  and deliverability work — deliberately out of scope rather than faked.
- **Static frontend.** A small vanilla-JS client keeps the repo
  build-free and puts the engineering weight on the API. Known
  trade-off: the demo stores the JWT in `localStorage`; a production
  client should use an httpOnly cookie with CSRF protection.
- **Fail closed in production.** With `NODE_ENV=production` the server
  refuses to start without `JWT_SECRET`; demo seeding is one env flag
  away from off.

## Project structure

```
src/
  server.js      entry point: env config, DB, demo seed, listen
  app.js         HTTP routing, auth middleware, RBAC, responses
  auth.js        scrypt password hashing + JWT HS256 (node:crypto)
  db.js          SQLite schema + repository (all SQL lives here)
  followup.js    pipeline transitions + follow-up cadence/due logic
  templates.js   message-template text generation (sends nothing)
  validation.js  payload + pagination validation
  seed.js        demo users + sample leads (labelled sample data)
public/          static frontend (index.html, app.js, styles.css)
test/            node:test unit + HTTP integration tests
data/            sample-leads.json (labelled) + runtime SQLite file (gitignored)
Dockerfile · .github/workflows/ci.yml · .env.example
```

## Roadmap

- React frontend against the same API (the API is already decoupled)
- Postgres repository implementation for multi-instance deployment
- Refresh tokens / httpOnly-cookie session option
- Lead activity timeline (notes + contact history per lead)
- CSV import/export and duplicate-lead detection
- Opt-in reminder notifications for due follow-ups (owner-facing only)

## Author

**Edla Ankit** — final-year B.Tech CSE, Hyderabad. Interests: full-stack
development and AI/GenAI applications.

## License

MIT — see [LICENSE](LICENSE).
