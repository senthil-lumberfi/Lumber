import { service, misconfigured, json } from "./_runtime.js";
import { sessionCookie, clearSessionCookie, COOKIE_NAME, readCookie } from "../server/session.mjs";

function cookiesFor(req, r) {
  const secure = req.headers["x-forwarded-proto"] === "https";
  const out = [];
  if (r.setSession) out.push(sessionCookie(r.setSession.token, r.setSession.maxAgeSec, secure));
  if (r.clearSession) out.push(clearSessionCookie(secure));
  return out;
}

export default async function handler(req, res) {
  if (!service) return misconfigured(res);
  const token = readCookie(req.headers.cookie, COOKIE_NAME);
  const r = await service.getSession(token);
  json(res, r.status, r.body, cookiesFor(req, r));
}
