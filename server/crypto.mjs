import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/* Cryptographically secure, uniformly distributed 6-digit code. */
export function generateOtp() {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function newId() {
  return randomBytes(16).toString("base64url");
}

export function hmac(secret, data) {
  return createHmac("sha256", secret).update(data).digest();
}

/* Only this keyed hash is stored. Bound to email + challenge so it can't be replayed. */
export function hashOtp(secret, email, challengeId, otp) {
  return hmac(secret, `otp:v1:${challengeId}:${email}:${otp}`).toString("base64url");
}

/* Store keys are keyed hashes, so the store never uses raw emails or IPs as keys. */
export function storeKey(secret, kind, value) {
  return kind + "_" + hmac(secret, `key:${kind}:${value}`).toString("hex").slice(0, 48);
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}
