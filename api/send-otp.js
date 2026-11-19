import { service, misconfigured, json, guarded } from "./_runtime.js";
import { sessionCookie, clearSessionCookie, COOKIE_NAME, readCookie } from "../server/session.mjs";

function cookiesFor(req, r) {
  const secure = req.headers["x-forwarded-proto"] === "https";
  const out = [];
  if (r.setSession) out.push(sessionCookie(r.setSession.token, r.setSession.maxAgeSec, secure));
  if (r.clearSession) out.push(clearSessionCookie(secure));
  return out;
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

export default guarded("send-otp", async function handler(req, res) {
  if (!service) return misconfigured(res);
  if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" });
  if (!sameOrigin(req)) return json(res, 403, { error: "bad_origin" });

  const body = req.body || {};
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket?.remoteAddress || "unknown";
  const r = await service.sendOtp({ email: body.email, ip, intent: body.intent });
  json(res, r.status, r.body, cookiesFor(req, r));
});
