/* Wiring for the Netlify function. Production only:
   - config comes from Netlify environment variables (never a .env file);
   - dev-only options are off (mock/inbox email refused, DEV_ALLOWED_EMAILS ignored);
   - storage is always Netlify Blobs. There is no in-memory fallback: if Blobs is
     unavailable, requests fail with an error instead of running without limits.
   Shorter network timeouts keep a request inside the function time limit. */
import { loadConfig, configProblems } from "./config.mjs";
import { createSheetAccessCheck } from "./access.mjs";
import { createEmailSender } from "./email.mjs";
import { createService } from "./service.mjs";
import { createBlobStore } from "./store-blobs.mjs";
import { createWebHandler } from "./web.mjs";

export const NETLIFY_TIMEOUTS = {
  sheetMs: 4000,
  smtp: { connectionTimeout: 4000, greetingTimeout: 4000, socketTimeout: 6000 },
};

function misconfigured(req) {
  const api = new URL(req.url).pathname.startsWith("/api/");
  const headers = { "Cache-Control": "no-store", "Content-Type": api ? "application/json; charset=utf-8" : "text/plain; charset=utf-8" };
  return new Response(api ? JSON.stringify({ error: "server_misconfigured" }) : "Service unavailable", { status: 503, headers });
}

export function createNetlifyHandler({ legacyAppHtml, env = process.env, store, log = console } = {}) {
  let handler = null;
  let problems = null;

  function init() {
    if (handler || problems) return;
    const cfg = loadConfig(env, { dev: false });
    const p = configProblems(cfg);
    if (p.length) {
      problems = p;
      // Problem names only, never values.
      log.error("[config] refusing to serve until environment variables are fixed:\n  - " + p.join("\n  - "));
      return;
    }
    const service = createService({
      cfg,
      store: store || createBlobStore(),
      sendEmail: createEmailSender(cfg, { smtpTimeouts: NETLIFY_TIMEOUTS.smtp }),
      checkAccess: createSheetAccessCheck(cfg, fetch, { timeoutMs: NETLIFY_TIMEOUTS.sheetMs }),
      log,
    });
    handler = createWebHandler({ service, legacyAppHtml, log });
  }

  return async function netlifyHandler(req, context = {}) {
    init();
    if (!handler) return misconfigured(req);
    return handler(req, { ip: context.ip || "unknown" });
  };
}
