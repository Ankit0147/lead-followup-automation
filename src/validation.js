// Input validation for lead payloads. Returns { value, errors } where
// `value` holds only the known, cleaned fields and `errors` is a list of
// human-readable problems (empty when the payload is valid).

import { isValidStatus } from "./followup.js";

export const SOURCES = ["website", "referral", "walk-in", "phone", "social", "other"];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanString(v) {
  return typeof v === "string" ? v.trim() : undefined;
}

function checkLength(errors, field, value, max) {
  if (value !== undefined && value.length > max) {
    errors.push(`${field} must be at most ${max} characters`);
  }
}

/**
 * Validate a create payload (partial = false) or an update payload
 * (partial = true, where omitted fields are left unchanged).
 */
export function validateLead(input, { partial = false } = {}) {
  const errors = [];
  const value = {};

  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { value, errors: ["request body must be a JSON object"] };
  }

  const name = cleanString(input.name);
  if (name !== undefined) {
    if (name.length < 2) errors.push("name must be at least 2 characters");
    checkLength(errors, "name", name, 80);
    value.name = name;
  } else if (!partial) {
    errors.push("name is required");
  }

  const email = cleanString(input.email);
  if (email !== undefined && email !== "") {
    if (!EMAIL_RE.test(email)) errors.push("email must be a valid email address");
    checkLength(errors, "email", email, 120);
    value.email = email.toLowerCase();
  } else if (email === "" && partial) {
    value.email = null; // allow clearing a field on update
  }

  const phone = cleanString(input.phone);
  if (phone !== undefined && phone !== "") {
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15) {
      errors.push("phone must contain 7 to 15 digits");
    }
    value.phone = phone;
  } else if (phone === "" && partial) {
    value.phone = null;
  }

  if (!partial && !value.email && !value.phone) {
    errors.push("at least one of email or phone is required so the lead can be contacted");
  }

  for (const [field, max] of [["businessName", 120], ["interest", 200], ["notes", 1000]]) {
    const v = cleanString(input[field]);
    if (v !== undefined) {
      checkLength(errors, field, v, max);
      value[field] = v === "" ? null : v;
    }
  }

  if (input.source !== undefined) {
    if (!SOURCES.includes(input.source)) {
      errors.push(`source must be one of: ${SOURCES.join(", ")}`);
    } else {
      value.source = input.source;
    }
  } else if (!partial) {
    value.source = "other";
  }

  if (input.status !== undefined) {
    if (!isValidStatus(input.status)) {
      errors.push("status must be one of: new, contacted, qualified, proposal, won, lost");
    } else {
      value.status = input.status;
    }
  }

  if (input.nextFollowUpAt !== undefined) {
    if (input.nextFollowUpAt === null) {
      value.nextFollowUpAt = null;
    } else {
      const when = new Date(input.nextFollowUpAt);
      if (Number.isNaN(when.getTime())) {
        errors.push("nextFollowUpAt must be a valid ISO date-time or null");
      } else {
        value.nextFollowUpAt = when.toISOString();
      }
    }
  }

  return { value, errors };
}

/**
 * Validate a register / admin-create-user payload.
 * Role is only honoured when `allowRole` is true (admin creating a user);
 * public registration always creates a member, so nobody can self-promote.
 */
export function validateUserInput(input, { allowRole = false } = {}) {
  const errors = [];
  const value = {};
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { value, errors: ["request body must be a JSON object"] };
  }
  const name = cleanString(input.name);
  if (!name || name.length < 2) errors.push("name must be at least 2 characters");
  else if (name.length > 80) errors.push("name must be at most 80 characters");
  else value.name = name;

  const email = cleanString(input.email);
  if (!email || !EMAIL_RE.test(email)) errors.push("email must be a valid email address");
  else value.email = email.toLowerCase();

  if (typeof input.password !== "string" || input.password.length < 10) {
    errors.push("password must be at least 10 characters");
  } else if (input.password.length > 200) {
    errors.push("password must be at most 200 characters");
  } else {
    value.password = input.password;
  }

  if (allowRole && input.role !== undefined) {
    if (!["admin", "member"].includes(input.role)) {
      errors.push("role must be one of: admin, member");
    } else {
      value.role = input.role;
    }
  } else {
    value.role = "member";
  }
  return { value, errors };
}

/** Parse ?page=&limit= with safe bounds. Returns { page, limit } or null. */
export function parsePagination(url) {
  const page = Number(url.searchParams.get("page") ?? 1);
  const limit = Number(url.searchParams.get("limit") ?? 20);
  if (!Number.isInteger(page) || page < 1) return null;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return null;
  return { page, limit };
}
