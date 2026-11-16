/* HTTP layer for the Netlify function, using standard Request/Response objects.
   Same routes and checks as the local server (server/app.mjs):
     GET  /api/session      POST /api/send-otp | /api/verify-otp | /api/logout
     GET  /app/             the Partner Hub page, only with a valid session
   POSTs must be JSON, same-origin and at most 4 KB. API responses are no-store. */
import { COOKIE_NAME, clearSessionCookie, readCookie, sessionCookie } from "./session.mjs";

const PAGE_HEADERS = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};
const BODY_LIMIT = 4096;

function respond(status, body, headers = {}, cookies = []) {
  const h = new Headers({ ...PAGE_HEADERS, ...headers });
  for (const c of cookies) h.append("Set-Cookie", c);
  return new Response(body, { status, headers: h });
}

function json(status, data, cookies = []) {
  return respond(status, JSON.stringify(data), { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, cookies);
}

async function readJson(req) {
  const type = String(req.headers.get("content-type") || "");
  if (!type.toLowerCase().startsWith("application/json")) throw Object.assign(new Error("type"), { code: 415 });
  if (Number(req.headers.get("content-length") || 0) > BODY_LIMIT) throw Object.assign(new Error("size"), { code: 413 });
  const chunks = [];
  let size = 0;
  if (req.body) {
    const reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > BODY_LIMIT) { await reader.cancel().catch(() => {}); throw Object.assign(new Error("size"), { code: 413 }); }
      chunks.push(value);
    }
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
  catch { throw Object.assign(new Error("json"), { code: 400 }); }
}

/* Rejects cross-site POSTs: a browser always sends Origin on a cross-origin POST. */
function sameOrigin(req, url) {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try { return new URL(origin).host === url.host; } catch { return false; }
}

export function createWebHandler({ service, legacyAppHtml, log = console }) {
  if (typeof legacyAppHtml !== "string" || !legacyAppHtml) throw new Error("legacyAppHtml is required");

  return async function handle(req, { ip } = {}) {
    const url = new URL(req.url);
    const { pathname } = url;
    const secure = url.protocol === "https:";

    const cookiesFor = r => {
      const out = [];
      if (r.setSession) out.push(sessionCookie(r.setSession.token, r.setSession.maxAgeSec, secure));
      if (r.clearSession) out.push(clearSessionCookie(secure));
      return out;
    };

    try {
      if (pathname.startsWith("/api/")) {
        if (req.method === "GET" && pathname === "/api/session") {
          const r = await service.getSession(readCookie(req.headers.get("cookie"), COOKIE_NAME));
          return json(r.status, r.body, cookiesFor(r));
        }
        const routes = {
          "/api/send-otp": body => service.sendOtp({ email: body.email, ip }),
          "/api/verify-otp": body => service.verifyOtp({ email: body.email, otp: body.otp }),
          "/api/logout": async () => ({ status: 200, body: { ok: true }, clearSession: true }),
        };
        const handler = routes[pathname];
        if (!handler) return json(404, { error: "not_found" });
        if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
        if (!sameOrigin(req, url)) return json(403, { error: "bad_origin" });

        let body;
        try { body = await readJson(req); }
        catch (e) { return json(e.code || 400, { error: "bad_request" }); }

        const r = await handler(body || {});
        return json(r.status, r.body, cookiesFor(r));
      }

      if (pathname === "/app") return respond(301, null, { Location: "/app/" });
      if (pathname === "/app/" || pathname === "/app/index.html") {
        if (req.method !== "GET" && req.method !== "HEAD") return respond(405, null);
        const r = await service.getSession(readCookie(req.headers.get("cookie"), COOKIE_NAME));
        const cookies = cookiesFor(r);
        if (r.status !== 200) return respond(302, null, { Location: "/", "Cache-Control": "no-store" }, cookies);
        return respond(200, req.method === "HEAD" ? null : legacyAppHtml, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        }, cookies);
      }

      return respond(404, "Not found", { "Content-Type": "text/plain; charset=utf-8" });
    } catch (err) {
      log.error("[server] unhandled error:", err?.name || "Error", err?.message);
      return pathname.startsWith("/api/")
        ? json(500, { error: "server_error" })
        : respond(500, "Server error", { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    }
  };
}
