/* End-to-end tests through the real HTTP layer (no Vite, no network, no real email). */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../server/config.mjs";
import { createMemoryStore } from "../server/store.mjs";
import { createService } from "../server/service.mjs";
import { createApp } from "../server/app.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const quiet = { warn() {}, error() {}, log() {} };
const outbox = [];
let server, base;

before(async () => {
  const cfg = loadConfig({
    OTP_SECRET: "o".repeat(40), SESSION_SECRET: "s".repeat(40),
    ACCESS_SHEET_ID: "x".repeat(30), OTP_FROM_EMAIL: "a@b.co", EMAIL_PROVIDER: "mock",
  }, { dev: true });
  const service = createService({
    cfg, store: createMemoryStore(), log: quiet,
    checkAccess: async e => (e === "partner@acme.com" ? { allowed: true, company: "Acme" } : { allowed: false }),
    sendEmail: async (to, otp) => { outbox.push({ to, otp }); },
  });
  const handler = createApp({ service, legacyAppFile: path.join(root, "app", "index.html"), log: quiet });
  server = http.createServer(handler);
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const post = (p, body, headers = {}) =>
  fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), redirect: "manual" });

test("/app/ without a session redirects to sign-in", async () => {
  const r = await fetch(base + "/app/", { redirect: "manual" });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), "/");
});

test("full flow: send -> verify -> HttpOnly cookie -> /api/session -> /app/ -> logout", async () => {
  const s = await post("/api/send-otp", { email: "partner@acme.com" });
  assert.equal(s.status, 200);
  const code = outbox.at(-1).otp;

  const bad = await post("/api/verify-otp", { email: "partner@acme.com", otp: code === "000000" ? "111111" : "000000" });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, "incorrect");

  const v = await post("/api/verify-otp", { email: "partner@acme.com", otp: code });
  assert.equal(v.status, 200);
  const setCookie = v.headers.get("set-cookie");
  assert.match(setCookie, /^lph_session=v1\./);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  const body = await v.json();
  assert.equal(body.token, undefined, "token must not be exposed to JavaScript");
  const cookie = setCookie.split(";")[0];

  const sess = await fetch(base + "/api/session", { headers: { cookie } });
  assert.deepEqual(await sess.json(), { authenticated: true, email: "partner@acme.com", company: "Acme", expiresAt: body.expiresAt });

  const app = await fetch(base + "/app/", { headers: { cookie }, redirect: "manual" });
  assert.equal(app.status, 200);
  const html = await app.text();
  assert.match(html, /Lumber Partner Hub/);
  assert.match(html, /\[OTP integration\]/);
  assert.equal(app.headers.get("cache-control"), "no-store");

  const out = await post("/api/logout", {}, { cookie });
  assert.match(out.headers.get("set-cookie"), /Max-Age=0/);
});

test("forged cookie is rejected on /app/ and cleared", async () => {
  const r = await fetch(base + "/app/", { headers: { cookie: "lph_session=v1.e30.AAAA" }, redirect: "manual" });
  assert.equal(r.status, 302);
  assert.match(r.headers.get("set-cookie") || "", /Max-Age=0/);
});

test("cross-site POST is refused", async () => {
  const r = await post("/api/send-otp", { email: "partner@acme.com" }, { Origin: "https://evil.example" });
  assert.equal(r.status, 403);
});

test("non-JSON POST and oversized body are refused", async () => {
  const form = await fetch(base + "/api/send-otp", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "email=a@b.co" });
  assert.equal(form.status, 415);
  const big = await post("/api/send-otp", { email: "a@b.co", pad: "x".repeat(5000) });
  assert.equal(big.status, 413);
});

test("unregistered email -> 403 through HTTP", async () => {
  const r = await post("/api/send-otp", { email: "nobody@else.com" });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, "not_registered");
});

test("project files are never served", async () => {
  for (const p of ["/.env", "/.dev-outbox/latest.json", "/server/config.mjs", "/reference/x.html", "/app/other.html", "/package.json"]) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
});

test("API responses are not cacheable", async () => {
  const r = await fetch(base + "/api/session");
  assert.equal(r.status, 401);
  assert.equal(r.headers.get("cache-control"), "no-store");
});
