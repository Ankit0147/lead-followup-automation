import { test } from "node:test";
import assert from "node:assert/strict";
import { hashPassword, signToken, verifyPassword, verifyToken } from "../src/auth.js";

test("password hashing: verifies correct password, rejects wrong one, never stores plaintext", () => {
  const stored = hashPassword("correct horse battery staple");
  assert.ok(!stored.includes("correct horse"));
  assert.match(stored, /^scrypt\$/);
  assert.equal(verifyPassword("correct horse battery staple", stored), true);
  assert.equal(verifyPassword("wrong password", stored), false);
  // Same password hashes differently each time (random salt).
  assert.notEqual(hashPassword("correct horse battery staple"), stored);
});

test("JWT: round-trips claims", () => {
  const token = signToken({ sub: "u1", role: "admin" }, "test-secret");
  const claims = verifyToken(token, "test-secret");
  assert.equal(claims.sub, "u1");
  assert.equal(claims.role, "admin");
  assert.ok(claims.exp > claims.iat);
});

test("JWT: rejects wrong secret, tampered payload, and expired tokens", () => {
  const token = signToken({ sub: "u1", role: "member" }, "test-secret");
  assert.equal(verifyToken(token, "other-secret"), null);

  const [header, , signature] = token.split(".");
  const forgedPayload = Buffer.from(
    JSON.stringify({ sub: "u1", role: "admin", exp: 9999999999 }),
  ).toString("base64url");
  assert.equal(verifyToken(`${header}.${forgedPayload}.${signature}`, "test-secret"), null);

  const expired = signToken({ sub: "u1" }, "test-secret", { ttlSeconds: -10 });
  assert.equal(verifyToken(expired, "test-secret"), null);
  assert.equal(verifyToken("not-a-jwt", "test-secret"), null);
});
