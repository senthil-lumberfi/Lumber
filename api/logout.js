import { misconfigured, json, problems } from "./_runtime.js";
import { clearSessionCookie } from "../server/session.mjs";

export default async function handler(req, res) {
  if (problems.length) return misconfigured(res);
  const secure = req.headers["x-forwarded-proto"] === "https";
  json(res, 200, { ok: true }, [clearSessionCookie(secure)]);
}
