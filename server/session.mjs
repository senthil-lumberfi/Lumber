/* Stateless signed session token, carried only in an HttpOnly cookie.
   Format: v1.<base64url(JSON payload)>.<base64url(HMAC-SHA256)> */
import { hmac, safeEqual } from "./crypto.mjs";

export const COOKIE_NAME = "lph_session";

export function signSession(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = hmac(secret, "session:v1." + body).toString("base64url");
  return `v1.${body}.${sig}`;
}

/* Payload, or null if missing, tampered, malformed or expired. */
export function verifySession(token, secret, now) {
  if (typeof token !== "string" || !token || token.length > 2048) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  const expected = hmac(secret, "session:v1." + parts[1]).toString("base64url");
  if (!safeEqual(parts[2], expected)) return null;
  let p;
  try { p = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")); } catch { return null; }
  if (!p || typeof p.sub !== "string" || typeof p.exp !== "number" || now >= p.exp) return null;
  return p;
}

export function sessionCookie(token, maxAgeSec, secure) {
  return [
    `${COOKIE_NAME}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
    secure ? "Secure" : "",
  ].filter(Boolean).join("; ");
}

export const clearSessionCookie = secure => sessionCookie("", 0, secure);

export function readCookie(cookieHeader, name = COOKIE_NAME) {
  for (const part of String(cookieHeader || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}
