// Authentication primitives built only on node:crypto.
//
// Passwords: scrypt with a per-user random salt. The stored string is
//   scrypt$<N>$<r>$<p>$<salt-hex>$<derived-key-hex>
// Plaintext passwords are never stored or logged.
//
// Tokens: JSON Web Tokens signed with HS256 (HMAC-SHA256), implemented
// directly so the project needs zero npm dependencies. Verification pins
// the algorithm to HS256 (no alg-confusion), compares signatures in
// constant time, and enforces the `exp` claim.

import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password) {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, SCRYPT.keylen, SCRYPT);
  return [
    "scrypt",
    SCRYPT.N,
    SCRYPT.r,
    SCRYPT.p,
    salt.toString("hex"),
    key.toString("hex"),
  ].join("$");
}

export function verifyPassword(password, stored) {
  try {
    const [scheme, n, r, p, saltHex, keyHex] = String(stored).split("$");
    if (scheme !== "scrypt") return false;
    const expected = Buffer.from(keyHex, "hex");
    const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function base64url(input) {
  return Buffer.from(input).toString("base64url");
}

function sign(data, secret) {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

/**
 * Issue an HS256 JWT. `claims` should carry sub (user id), email, role, name.
 * @returns {string} compact JWT
 */
export function signToken(claims, secret, { ttlSeconds = 60 * 60 * 8 } = {}) {
  if (!secret) throw new Error("JWT secret is required");
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({ ...claims, iat: now, exp: now + ttlSeconds }),
  );
  const data = `${header}.${payload}`;
  return `${data}.${sign(data, secret)}`;
}

/**
 * Verify an HS256 JWT.
 * @returns {object|null} decoded claims, or null if invalid/expired/tampered.
 */
export function verifyToken(token, secret) {
  if (!secret || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, signature] = parts;

  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (header.alg !== "HS256") return null; // pin the algorithm

  const expected = Buffer.from(sign(`${headerPart}.${payloadPart}`, secret));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }
  if (typeof payload.exp !== "number" || payload.exp <= Math.floor(Date.now() / 1000)) {
    return null;
  }
  return payload;
}
