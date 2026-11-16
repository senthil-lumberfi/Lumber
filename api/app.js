import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { service, problems } from "./_runtime.js";
import { sessionCookie, clearSessionCookie, COOKIE_NAME, readCookie } from "../server/session.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export default async function handler(req, res) {
  if (problems.length) {
    res.status(503).end("Server misconfigured");
    return;
  }

  const token = readCookie(req.headers.cookie, COOKIE_NAME);
  const r = await service.getSession(token);

  const secure = req.headers["x-forwarded-proto"] === "https";
  const cookies = [];
  if (r.setSession) cookies.push(sessionCookie(r.setSession.token, r.setSession.maxAgeSec, secure));
  if (r.clearSession) cookies.push(clearSessionCookie(secure));

  if (r.status !== 200) {
    if (cookies.length) res.setHeader("Set-Cookie", cookies);
    res.setHeader("Cache-Control", "no-store");
    res.redirect(302, "/");
    return;
  }

  const html = await readFile(path.join(root, "app", "index.html"));
  if (cookies.length) res.setHeader("Set-Cookie", cookies);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.status(200).end(html);
}
