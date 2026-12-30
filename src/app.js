// HTTP layer: routing, JSON parsing, auth, RBAC, response shaping.
// Uses only node:http — no framework, no npm dependencies.

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hashPassword, signToken, verifyPassword, verifyToken } from "./auth.js";
import { parsePagination, validateLead, validateUserInput } from "./validation.js";
import {
  STATUSES,
  TERMINAL_STATUSES,
  canTransition,
} from "./followup.js";
import { CHANNELS, TEMPLATE_TYPES, generateMessage } from "./templates.js";

const MAX_BODY_BYTES = 64 * 1024;
const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "public");

// Static frontend (vanilla HTML/CSS/JS, no build step). Whitelisted files
// only, so there is no path-traversal surface.
const STATIC_FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

function sendError(res, status, code, message, details) {
  sendJson(res, status, {
    error: { code, message, ...(details ? { details } : {}) },
  });
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const err = new Error("request body too large");
      err.status = 413;
      err.code = "body_too_large";
      throw err;
    }
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const err = new Error("request body must be valid JSON");
    err.status = 400;
    err.code = "invalid_json";
    throw err;
  }
}

function parseAsOf(url, res) {
  const raw = url.searchParams.get("asOf");
  if (!raw) return new Date();
  const asOf = new Date(raw);
  if (Number.isNaN(asOf.getTime())) {
    sendError(res, 400, "invalid_query", "asOf must be a valid ISO date-time");
    return null;
  }
  return asOf;
}

/**
 * Build the HTTP server.
 * @param {object} opts
 * @param {import("./db.js").CrmRepository} opts.repository
 * @param {string} opts.jwtSecret
 * @param {number} [opts.tokenTtlSeconds]
 */
export function createApp({ repository, jwtSecret, tokenTtlSeconds = 60 * 60 * 8 }) {
  if (!repository) throw new Error("repository is required");
  if (!jwtSecret) throw new Error("jwtSecret is required");

  function issueToken(user) {
    return signToken(
      { sub: user.id, email: user.email, role: user.role, name: user.name },
      jwtSecret,
      { ttlSeconds: tokenTtlSeconds },
    );
  }

  /** Returns the authenticated user claims, or sends 401 and returns null. */
  function authenticate(req, res) {
    const header = req.headers.authorization ?? "";
    const [scheme, token] = header.split(" ");
    if (scheme !== "Bearer" || !token) {
      sendError(res, 401, "unauthorized", "Missing Bearer token");
      return null;
    }
    const claims = verifyToken(token, jwtSecret);
    if (!claims) {
      sendError(res, 401, "unauthorized", "Invalid or expired token");
      return null;
    }
    return claims;
  }

  function requireAdmin(user, res) {
    if (user.role !== "admin") {
      sendError(res, 403, "forbidden", "This action requires the admin role");
      return false;
    }
    return true;
  }

  /** Member scope: members only ever see their own leads. */
  function scopeOwnerId(user) {
    return user.role === "admin" ? null : user.sub;
  }

  /**
   * Load a lead the user is allowed to see. Another member's lead returns
   * 404 (not 403) so its existence is not leaked.
   */
  function visibleLead(user, id, res) {
    const lead = repository.getLead(id);
    if (!lead || (user.role !== "admin" && lead.ownerId !== user.sub)) {
      sendError(res, 404, "not_found", `No lead with id ${id}`);
      return null;
    }
    return lead;
  }

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      const path = url.pathname.replace(/\/+$/, "") || "/";
      const method = req.method;

      // ---- public: health + static frontend -----------------------------
      if (method === "GET" && path === "/health") {
        return sendJson(res, 200, { status: "ok", service: "lead-followup-automation" });
      }
      if (method === "GET" && STATIC_FILES[path]) {
        const [file, type] = STATIC_FILES[path];
        const body = readFileSync(join(PUBLIC_DIR, file));
        res.writeHead(200, { "content-type": type, "x-content-type-options": "nosniff" });
        return res.end(body);
      }

      // ---- public: auth --------------------------------------------------
      if (method === "POST" && path === "/api/auth/register") {
        const body = await readJsonBody(req);
        // allowRole=false: public registration can never create an admin.
        const { value, errors } = validateUserInput(body, { allowRole: false });
        if (errors.length) {
          return sendError(res, 400, "validation_failed", "Registration is invalid", errors);
        }
        if (repository.getCredentialsByEmail(value.email)) {
          return sendError(res, 409, "email_taken", "An account with this email already exists");
        }
        const user = repository.createUser({
          name: value.name,
          email: value.email,
          passwordHash: hashPassword(value.password),
          role: "member",
        });
        return sendJson(res, 201, { user, token: issueToken(user) });
      }

      if (method === "POST" && path === "/api/auth/login") {
        const body = await readJsonBody(req);
        const email = typeof body.email === "string" ? body.email : "";
        const password = typeof body.password === "string" ? body.password : "";
        const creds = repository.getCredentialsByEmail(email);
        // Same error for unknown email and wrong password (no enumeration).
        if (!creds || !verifyPassword(password, creds.passwordHash)) {
          return sendError(res, 401, "invalid_credentials", "Email or password is incorrect");
        }
        return sendJson(res, 200, { user: creds.user, token: issueToken(creds.user) });
      }

      if (!path.startsWith("/api/")) {
        return sendError(res, 404, "not_found", `No route for ${method} ${path}`);
      }

      // ---- everything below requires a valid JWT -------------------------
      const user = authenticate(req, res);
      if (!user) return;

      if (method === "GET" && path === "/api/auth/me") {
        const me = repository.getUserById(user.sub);
        if (!me) return sendError(res, 401, "unauthorized", "Account no longer exists");
        return sendJson(res, 200, { user: me });
      }

      // ---- admin-only user management ------------------------------------
      if (path === "/api/users") {
        if (!requireAdmin(user, res)) return;
        if (method === "GET") {
          return sendJson(res, 200, { users: repository.listUsers() });
        }
        if (method === "POST") {
          const body = await readJsonBody(req);
          const { value, errors } = validateUserInput(body, { allowRole: true });
          if (errors.length) {
            return sendError(res, 400, "validation_failed", "User payload is invalid", errors);
          }
          if (repository.getCredentialsByEmail(value.email)) {
            return sendError(res, 409, "email_taken", "An account with this email already exists");
          }
          const created = repository.createUser({
            name: value.name,
            email: value.email,
            passwordHash: hashPassword(value.password),
            role: value.role,
          });
          return sendJson(res, 201, { user: created });
        }
        return sendError(res, 405, "method_not_allowed", `${method} is not supported on ${path}`);
      }

      // ---- stats & due follow-ups ----------------------------------------
      if (method === "GET" && path === "/api/stats") {
        const asOf = parseAsOf(url, res);
        if (!asOf) return;
        return sendJson(res, 200, repository.stats(scopeOwnerId(user), asOf));
      }

      if (method === "GET" && path === "/api/follow-ups/due") {
        const asOf = parseAsOf(url, res);
        if (!asOf) return;
        const paging = parsePagination(url);
        if (!paging) {
          return sendError(res, 400, "invalid_query", "page must be >= 1 and limit between 1 and 100");
        }
        const result = repository.listLeads({
          ownerId: scopeOwnerId(user),
          dueAsOf: asOf,
          ...paging,
        });
        return sendJson(res, 200, { asOf: asOf.toISOString(), ...result });
      }

      // ---- leads collection ------------------------------------------------
      if (path === "/api/leads") {
        if (method === "GET") {
          const paging = parsePagination(url);
          if (!paging) {
            return sendError(res, 400, "invalid_query", "page must be >= 1 and limit between 1 and 100");
          }
          const status = url.searchParams.get("status") ?? undefined;
          if (status && !STATUSES.includes(status)) {
            return sendError(res, 400, "invalid_query", `status must be one of: ${STATUSES.join(", ")}`);
          }
          let dueAsOf;
          if (url.searchParams.get("due") === "true") {
            dueAsOf = parseAsOf(url, res);
            if (!dueAsOf) return;
          }
          const result = repository.listLeads({
            ownerId: scopeOwnerId(user),
            status,
            q: url.searchParams.get("q") ?? undefined,
            dueAsOf,
            ...paging,
          });
          return sendJson(res, 200, result);
        }

        if (method === "POST") {
          const body = await readJsonBody(req);
          const { value, errors } = validateLead(body);
          if (errors.length) {
            return sendError(res, 400, "validation_failed", "Lead payload is invalid", errors);
          }
          // Ownership: members own what they create; an admin may assign.
          let ownerId = user.sub;
          if (body.ownerId !== undefined && body.ownerId !== user.sub) {
            if (user.role !== "admin") {
              return sendError(res, 403, "forbidden", "Members cannot create leads for another user");
            }
            if (!repository.getUserById(body.ownerId)) {
              return sendError(res, 400, "validation_failed", "ownerId does not match an existing user");
            }
            ownerId = body.ownerId;
          }
          return sendJson(res, 201, { lead: repository.createLead(ownerId, value) });
        }

        return sendError(res, 405, "method_not_allowed", `${method} is not supported on ${path}`);
      }

      // ---- single lead + sub-routes ---------------------------------------
      const match = path.match(/^\/api\/leads\/([^/]+)(\/follow-up|\/message-template)?$/);
      if (match) {
        const [, rawId, subRoute] = match;
        const lead = visibleLead(user, decodeURIComponent(rawId), res);
        if (!lead) return;

        if (!subRoute && method === "GET") {
          return sendJson(res, 200, { lead });
        }

        if (!subRoute && method === "PATCH") {
          const body = await readJsonBody(req);
          const { value, errors } = validateLead(body, { partial: true });
          if (errors.length) {
            return sendError(res, 400, "validation_failed", "Lead update is invalid", errors);
          }
          if (Object.keys(value).length === 0) {
            return sendError(res, 400, "validation_failed", "No updatable fields provided");
          }
          const mergedEmail = value.email !== undefined ? value.email : lead.email;
          const mergedPhone = value.phone !== undefined ? value.phone : lead.phone;
          if (!mergedEmail && !mergedPhone) {
            return sendError(res, 400, "validation_failed", "Lead must keep at least one of email or phone");
          }
          if (value.status && !canTransition(lead.status, value.status)) {
            return sendError(
              res, 409, "invalid_transition",
              `Cannot move a lead from "${lead.status}" to "${value.status}"`,
            );
          }
          return sendJson(res, 200, { lead: repository.updateLead(lead.id, value) });
        }

        if (!subRoute && method === "DELETE") {
          // Deletion is admin-only, even for the lead's owner.
          if (!requireAdmin(user, res)) return;
          repository.deleteLead(lead.id);
          res.writeHead(204);
          return res.end();
        }

        if (subRoute === "/follow-up" && method === "POST") {
          await readJsonBody(req); // optional body; must be valid JSON if sent
          if (TERMINAL_STATUSES.has(lead.status)) {
            return sendError(
              res, 409, "invalid_transition",
              `Lead is "${lead.status}" and no longer needs follow-ups`,
            );
          }
          return sendJson(res, 200, { lead: repository.recordFollowUp(lead.id) });
        }

        if (subRoute === "/message-template" && method === "GET") {
          const type = url.searchParams.get("type") ?? "initial";
          const channel = url.searchParams.get("channel") ?? "whatsapp";
          if (!TEMPLATE_TYPES.includes(type)) {
            return sendError(res, 400, "invalid_query", `type must be one of: ${TEMPLATE_TYPES.join(", ")}`);
          }
          if (!CHANNELS.includes(channel)) {
            return sendError(res, 400, "invalid_query", `channel must be one of: ${CHANNELS.join(", ")}`);
          }
          const message = generateMessage(lead, {
            type,
            channel,
            senderName: url.searchParams.get("senderName") ?? undefined,
            senderBusiness: url.searchParams.get("senderBusiness") ?? undefined,
          });
          return sendJson(res, 200, { leadId: lead.id, message });
        }

        return sendError(res, 405, "method_not_allowed", `${method} is not supported on ${path}`);
      }

      return sendError(res, 404, "not_found", `No route for ${method} ${path}`);
    } catch (err) {
      if (err.status) return sendError(res, err.status, err.code ?? "error", err.message);
      console.error(err);
      return sendError(res, 500, "internal_error", "Unexpected server error");
    }
  });
}
