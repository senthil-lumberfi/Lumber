/* Netlify function layer tests (server/web.mjs + server/netlify-runtime.mjs).
   Uses the memory store and a captured email sender: no network, no Blobs,
   no real email. Run: npm test */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../server/config.mjs";
import { createMemoryStore } from "../server/store.mjs";
import { createService } from "../server/service.mjs";
import { createWebHandler } from "../server/web.mjs";
import { createNetlifyHandler } from "../server/netlify-runtime.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const quiet = { warn() {}, error() {}, log() {} };
const HTML = "<!doctype html><html><body>PARTNER HUB PAGE</body></html>";
const BASE = "https://partners.example.test";
const E = "partner@acme.com";

function setup() {
  const cfg = loadConfig({
    OTP_SECRET: "o".repeat(40), SESSION_SECRET: "s".repeat(40),
    ACCESS_SHEET_ID: "x".repeat(30), OTP_FROM_EMAIL: "a@b.co", EMAIL_PROVIDER: "smtp",
  }, { dev: false });
  const outbox = [];
  const ips = [];
  const service = createService({
    cfg, store: createMemoryStore(), log: quiet,
    checkAccess: async e => (e === E ? { allowed: true, company: "Acme" } : { allowed: false }),
    sendEmail: async (to, otp) => { outbox.push({ to, otp }); },
  });
  const wrapped = { ...service, sendOtp: args => { ips.push(args.ip); return service.sendOtp(args); } };
  const handle = createWebHandler({ service: wrapped, legacyAppHtml: HTML, log: quiet });
  return { handle, outbox, ips };
}

const post = (p, body, headers = {}) => new Request(BASE + p, {
  method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body),
});
const cookieOf = res => (res.headers.getSetCookie()[0] || "").split(";")[0];

test("netlify: full sign-in flow, Secure HttpOnly cookie, gated /app/ page", async () => {
  const { handle, outbox, ips } = setup();

  const noSession = await handle(new Request(BASE + "/app/"));
  assert.equal(noSession.status, 302);
  assert.equal(noSession.headers.get("location"), "/");

  const s = await handle(post("/api/send-otp", { email: E }), { ip: "203.0.113.9" });
  assert.equal(s.status, 200);
  assert.equal(s.headers.get("cache-control"), "no-store");
  assert.deepEqual(ips, ["203.0.113.9"], "client IP from Netlify context reaches the rate limiter");
  assert.equal(outbox.length, 1);

  const v = await handle(post("/api/verify-otp", { email: E, otp: outbox[0].otp }));
  assert.equal(v.status, 200);
  const setCookie = v.headers.getSetCookie()[0];
  assert.match(setCookie, /^lph_session=v1\./);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Secure/);

  const page = await handle(new Request(BASE + "/app/", { headers: { cookie: cookieOf(v) } }));
  assert.equal(page.status, 200);
  assert.equal(await page.text(), HTML);
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  assert.equal(page.headers.get("cache-control"), "no-store");

  const sess = await handle(new Request(BASE + "/api/session", { headers: { cookie: cookieOf(v) } }));
  assert.deepEqual((await sess.json()).company, "Acme");

  const out = await handle(post("/api/logout", {}));
  assert.match(out.headers.getSetCookie()[0], /Max-Age=0/);
});

test("netlify: unlisted email gets no code", async () => {
  const { handle, outbox } = setup();
  const r = await handle(post("/api/send-otp", { email: "stranger@else.com" }), { ip: "1" });
  assert.equal(r.status, 403);
  assert.equal(outbox.length, 0);
});

test("netlify: request checks (origin, content type, size, method, unknown route)", async () => {
  const { handle, outbox } = setup();
  assert.equal((await handle(post("/api/send-otp", { email: E }, { Origin: "https://evil.test" }))).status, 403);
  assert.equal((await handle(post("/api/send-otp", { email: E }, { Origin: BASE }))).status, 200);
  const form = new Request(BASE + "/api/send-otp", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "email=a@b.co" });
  assert.equal((await handle(form)).status, 415);
  assert.equal((await handle(post("/api/send-otp", JSON.stringify({ email: E, pad: "x".repeat(5000) })))).status, 413);
  assert.equal((await handle(post("/api/verify-otp", "{not json"))).status, 400);
  assert.equal((await handle(new Request(BASE + "/api/send-otp"))).status, 405);
  assert.equal((await handle(post("/api/nope", {}))).status, 404);
  assert.equal((await handle(new Request(BASE + "/app"))).headers.get("location"), "/app/");
  assert.equal(outbox.length, 1);
});

test("netlify: cookie has no Secure flag only on plain http (netlify dev on localhost)", async () => {
  const { handle, outbox } = setup();
  await handle(new Request("http://localhost:8888/api/send-otp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: E }) }));
  const v = await handle(new Request("http://localhost:8888/api/verify-otp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: E, otp: outbox[0].otp }) }));
  assert.doesNotMatch(v.headers.getSetCookie()[0], /Secure/);
});

test("netlify: store failure -> 500 server_error, never a session", async () => {
  const cfg = loadConfig({ OTP_SECRET: "o".repeat(40), SESSION_SECRET: "s".repeat(40), ACCESS_SHEET_ID: "x".repeat(30), OTP_FROM_EMAIL: "a@b.co", EMAIL_PROVIDER: "smtp" });
  const broken = { update: async () => { throw new Error("blobs down"); } };
  const service = createService({ cfg, store: broken, log: quiet, checkAccess: async () => ({ allowed: true }), sendEmail: async () => { throw new Error("must not send"); } });
  const handle = createWebHandler({ service, legacyAppHtml: HTML, log: quiet });
  const s = await handle(post("/api/send-otp", { email: E }), { ip: "1" });
  assert.equal(s.status, 500);
  const v = await handle(post("/api/verify-otp", { email: E, otp: "123456" }));
  assert.equal(v.status, 500);
  assert.equal(v.headers.getSetCookie().length, 0);
});

const goodEnv = {
  OTP_SECRET: "o".repeat(40), SESSION_SECRET: "s".repeat(40), ACCESS_SHEET_ID: "x".repeat(30),
  EMAIL_PROVIDER: "smtp", SMTP_HOST: "smtp.example.test", SMTP_PORT: "465", SMTP_USER: "sender@example.test",
  SMTP_PASS: "super-secret-pass-value", OTP_FROM_EMAIL: "Hub <sender@example.test>",
};

test("netlify runtime: missing/dev-only config -> 503, problem names logged, no secret values", async () => {
  for (const env of [
    {},
    { ...goodEnv, EMAIL_PROVIDER: "mock" },
    { ...goodEnv, EMAIL_PROVIDER: "inbox" },
    { ...goodEnv, SMTP_PASS: "" },
    { ...goodEnv, SESSION_SECRET: goodEnv.OTP_SECRET },
  ]) {
    const logged = [];
    const h = createNetlifyHandler({ legacyAppHtml: HTML, env, store: createMemoryStore(), log: { ...quiet, error: (...a) => logged.push(a.join(" ")) } });
    const r = await h(post("/api/send-otp", { email: E }), { ip: "1" });
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), { error: "server_misconfigured" });
    const page = await h(new Request(BASE + "/app/"));
    assert.equal(page.status, 503);
    assert.ok(logged.length >= 1);
    for (const v of [goodEnv.SMTP_PASS, goodEnv.OTP_SECRET, goodEnv.SESSION_SECRET]) assert.ok(!logged.join("\n").includes(v));
  }
});

test("netlify runtime: DEV_ALLOWED_EMAILS is ignored in production", async () => {
  const h = createNetlifyHandler({
    legacyAppHtml: HTML, store: createMemoryStore(), log: quiet,
    env: { ...goodEnv, DEV_ALLOWED_EMAILS: "qa@example.test:QA", ACCESS_SHEET_ID: "x".repeat(30) },
  });
  // Valid config, so the handler runs; the sheet check is real code here, so
  // stub global fetch to an empty sheet answer: the dev address must be refused.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('/*O_o*/\ngoogle.visualization.Query.setResponse({"status":"ok","table":{"rows":[]}});');
  try {
    const r = await h(post("/api/send-otp", { email: "qa@example.test" }), { ip: "1" });
    assert.equal(r.status, 403);
  } finally { globalThis.fetch = realFetch; }
});

test("netlify runtime: no store injected -> uses Blobs, which fails closed outside Netlify", async () => {
  const h = createNetlifyHandler({ legacyAppHtml: HTML, env: goodEnv, log: quiet });
  const r = await h(post("/api/verify-otp", { email: E, otp: "123456" }));
  assert.equal(r.status, 500);
  assert.equal(r.headers.getSetCookie().length, 0);
});

test("build: embed script reproduces app/index.html exactly", async () => {
  execFileSync(process.execPath, [path.join(root, "scripts", "embed-legacy-app.mjs")], { cwd: root, stdio: "ignore" });
  const mod = await import("../netlify/generated/legacy-app.mjs?t=" + Date.now());
  assert.equal(mod.default, readFileSync(path.join(root, "app", "index.html"), "utf8"));
});

test("build: function routes and netlify.toml settings", async () => {
  const fn = readFileSync(path.join(root, "netlify", "functions", "auth.mjs"), "utf8");
  for (const p of ['"/api/*"', '"/app"', '"/app/"']) assert.ok(fn.includes(p), "function path " + p);
  const toml = readFileSync(path.join(root, "netlify.toml"), "utf8");
  assert.match(toml, /command = "npm run build:netlify"/);
  assert.match(toml, /publish = "dist"/);
  assert.match(toml, /functions = "netlify\/functions"/);
  assert.doesNotMatch(toml, /_SECRET\s*=|SMTP_PASS\s*=|API_KEY\s*=|_TOKEN\s*=/, "no secrets in netlify.toml");
  const gi = readFileSync(path.join(root, ".gitignore"), "utf8");
  for (const p of [".env", "netlify/generated", ".netlify", "dist", "node_modules", ".dev-outbox"]) assert.ok(gi.split(/\r?\n/).includes(p), ".gitignore has " + p);
});
