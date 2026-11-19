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

export default guarded("verify-otp", async function handler(req, res) {
  if (!service) return misconfigured(res);
  if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" });
  if (!sameOrigin(req)) return json(res, 403, { error: "bad_origin" });

  const body = req.body || {};
  const r = await service.verifyOtp({ email: body.email, otp: body.otp });
  json(res, r.status, r.body, cookiesFor(req, r));
});
