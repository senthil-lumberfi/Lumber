/* HTTP layer for the local server: API routes, the session-gated Partner Hub
   page at /app/, and the React auth UI (Vite in dev, built files otherwise). */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { COOKIE_NAME, clearSessionCookie, readCookie, sessionCookie } from "./session.mjs";
import { renderInboxPage } from "./dev-inbox.mjs";

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".webp": "image/webp",
};
const PAGE_HEADERS = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...PAGE_HEADERS, ...headers });
  res.end(body);
}

function sendJson(res, status, data, cookies = []) {
  const body = JSON.stringify(data);
  const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  if (cookies.length) headers["Set-Cookie"] = cookies;
  send(res, status, body, headers);
}

async function readJson(req, limit = 4096) {
  const type = String(req.headers["content-type"] || "");
  if (!type.toLowerCase().startsWith("application/json")) throw Object.assign(new Error("type"), { code: 415 });
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error("size"), { code: 413 });
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
  catch { throw Object.assign(new Error("json"), { code: 400 }); }
}

/* Rejects cross-site POSTs: a browser always sends Origin on a cross-origin POST. */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

export function createApp({ service, legacyAppFile, vite = null, distDir = null, devInbox = null, log = console }) {
  const secureCookie = req => Boolean(req.socket.encrypted);

  function cookiesFor(req, r) {
    const out = [];
    if (r.setSession) out.push(sessionCookie(r.setSession.token, r.setSession.maxAgeSec, secureCookie(req)));
    if (r.clearSession) out.push(clearSessionCookie(secureCookie(req)));
    return out;
  }

  async function api(req, res, pathname) {
    if (req.method === "GET" && pathname === "/api/session") {
      const r = await service.getSession(readCookie(req.headers.cookie, COOKIE_NAME));
      return sendJson(res, r.status, r.body, cookiesFor(req, r));
    }

    const routes = {
      "/api/send-otp": body => service.sendOtp({ email: body.email, ip: req.socket.remoteAddress, intent: body.intent }),
      "/api/verify-otp": body => service.verifyOtp({ email: body.email, otp: body.otp }),
      "/api/logout": async () => ({ status: 200, body: { ok: true }, clearSession: true }),
    };
    const handler = routes[pathname];
    if (!handler) return sendJson(res, 404, { error: "not_found" });
    if (req.method !== "POST") return sendJson(res, 405, { error: "method_not_allowed" }, []);
    if (!sameOrigin(req)) return sendJson(res, 403, { error: "bad_origin" });

    let body;
    try { body = await readJson(req); }
    catch (e) { return sendJson(res, e.code || 400, { error: "bad_request" }); }

    const r = await handler(body || {});
    return sendJson(res, r.status, r.body, cookiesFor(req, r));
  }

  /* The existing Partner Hub page. Served only after the session cookie is verified server-side. */
  async function legacyApp(req, res) {
    const r = await service.getSession(readCookie(req.headers.cookie, COOKIE_NAME));
    const cookies = cookiesFor(req, r);
    if (r.status !== 200) {
      return send(res, 302, "", { Location: "/", "Cache-Control": "no-store", ...(cookies.length ? { "Set-Cookie": cookies } : {}) });
    }
    const html = await readFile(legacyAppFile);
    send(res, 200, html, {
      "Content-Type": MIME[".html"],
      "Cache-Control": "no-store",
      ...(cookies.length ? { "Set-Cookie": cookies } : {}),
    });
  }

  async function staticFile(req, res, pathname) {
    const base = path.resolve(distDir);
    let file = path.resolve(base, "." + decodeURIComponent(pathname));
    if (!file.startsWith(base)) return send(res, 403, "Forbidden");
    try {
      if ((await stat(file)).isDirectory()) file = path.join(file, "index.html");
      await stat(file);
    } catch {
      file = path.join(base, "index.html"); // SPA fallback
    }
    const ext = path.extname(file);
    const cache = file.includes(path.sep + "assets" + path.sep) ? "public, max-age=31536000, immutable" : "no-cache";
    send(res, 200, await readFile(file), { "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": cache });
  }

  return async function handle(req, res) {
    const { pathname } = new URL(req.url, "http://localhost");
    try {
      if (pathname.startsWith("/api/")) return await api(req, res, pathname);
      if (pathname === "/app") return send(res, 301, "", { Location: "/app/" });
      if (pathname === "/app/" || pathname === "/app/index.html") {
        if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "");
        return await legacyApp(req, res);
      }
      // Local test inbox: only exists when EMAIL_PROVIDER=inbox under `npm run dev`.
      if (devInbox && pathname === "/dev-inbox") {
        if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "");
        return send(res, 200, renderInboxPage(devInbox.list()), {
          "Content-Type": MIME[".html"],
          "Cache-Control": "no-store",
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
        });
      }
      // Never serve server code, secrets, the dev outbox, or project files through Vite.
      if (/^\/(\.|server\/|scripts\/|tests\/|reference\/|app\/|netlify|package(-lock)?\.json|vite\.config|README)/i.test(pathname)) {
        return send(res, 404, "Not found");
      }
      if (vite) return vite.middlewares(req, res, () => send(res, 404, "Not found"));
      if (distDir) return await staticFile(req, res, pathname);
      return send(res, 404, "Not found");
    } catch (err) {
      log.error("[server] unhandled error:", err.message);
      if (!res.headersSent) sendJson(res, 500, { error: "server_error" });
      else res.end();
    }
  };
}
