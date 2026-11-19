/* Shared wiring for all Vercel API functions.
   Imported once per cold start; the module-level objects are reused across
   invocations within the same function instance. */
import { loadConfig, configProblems } from "../server/config.mjs";
import { createSheetAccessCheck } from "../server/access.mjs";
import { createEmailSender } from "../server/email.mjs";
import { createService } from "../server/service.mjs";
import { createKvStore, kvProblems } from "./_store-kv.js";

const cfg = loadConfig(process.env, { dev: false });
// Persistent OTP/rate-limit storage is required: no in-memory fallback.
const problems = [...configProblems(cfg), ...kvProblems(process.env)];
if (problems.length) {
  // Log problem names (never values) and let every request return 503.
  console.error("[config]", problems.join(" | "));
}

export { cfg, problems };

export const store = createKvStore();
export const service = problems.length
  ? null
  : createService({
      cfg,
      store,
      sendEmail: createEmailSender(cfg),
      checkAccess: createSheetAccessCheck(cfg),
    });

/* Shared response helpers */
export function json(res, status, data, cookies = []) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (cookies.length) res.setHeader("Set-Cookie", cookies);
  res.status(status).json(data);
}

export function misconfigured(res) {
  json(res, 503, { error: "server_misconfigured" });
}

/* Wraps an API handler so an unexpected failure (e.g. Redis unreachable) is logged
   by name and answered with JSON 500, instead of crashing the function.
   The log line never contains the request body, the code, or any secret. */
export function guarded(name, handler) {
  return async function guardedHandler(req, res) {
    try {
      return await handler(req, res);
    } catch (err) {
      console.error(`[${name}] failed:`, err?.name || "Error", "-", String(err?.message || "").slice(0, 200));
      if (!res.headersSent) json(res, 500, { error: "server_error" });
    }
  };
}
