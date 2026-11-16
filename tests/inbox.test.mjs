/* Local test inbox (EMAIL_PROVIDER=inbox). No network, no real email. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, configProblems } from "../server/config.mjs";
import { createEmailSender, EmailError } from "../server/email.mjs";
import { createDevInbox, renderInboxPage } from "../server/dev-inbox.mjs";
import { createMemoryStore } from "../server/store.mjs";
import { createService } from "../server/service.mjs";
import { createApp } from "../server/app.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const quiet = { warn() {}, error() {}, log() {} };
const ENV = {
  OTP_SECRET: "o".repeat(40), SESSION_SECRET: "s".repeat(40), ACCESS_SHEET_ID: "x".repeat(30),
  EMAIL_PROVIDER: "inbox", OTP_FROM_EMAIL: "Lumber Partner Hub <no-reply@example.com>",
};

async function captureConsole(fn) {
  const lines = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(orig)) console[k] = (...a) => lines.push(a.join(" "));
  try { await fn(); } finally { Object.assign(console, orig); }
  return lines.join("\n");
}

test("config: inbox allowed in dev, refused outside dev", () => {
  assert.deepEqual(configProblems(loadConfig(ENV, { dev: true })), []);
  assert.ok(configProblems(loadConfig(ENV, { dev: false })).some(p => p.includes("EMAIL_PROVIDER=inbox")));
});

test("inbox sender: stores the email, prints nothing, makes no network call", async () => {
  const inbox = createDevInbox();
  let fetched = 0;
  const send = createEmailSender(loadConfig(ENV, { dev: true }), { inbox, fetchImpl: async () => { fetched++; } });
  const printed = await captureConsole(() => send("melvin@acme.com", "482913"));
  assert.equal(printed, "", "code must not reach the terminal");
  assert.equal(fetched, 0);
  const [m] = inbox.list();
  assert.equal(m.to, "melvin@acme.com");
  assert.match(m.text, /482913/);
});

test("inbox sender: refused outside dev or without an inbox", async () => {
  const notDev = createEmailSender(loadConfig(ENV, { dev: false }), { inbox: createDevInbox() });
  assert.equal((await notDev("a@acme.com", "1").catch(e => e)).kind, "config");
  const noInbox = createEmailSender(loadConfig(ENV, { dev: true }), {});
  const err = await noInbox("a@acme.com", "1").catch(e => e);
  assert.ok(err instanceof EmailError);
  assert.equal(err.kind, "config");
});

test("inbox: newest first, capped, expires after the TTL", () => {
  let t = 0;
  const inbox = createDevInbox({ max: 2, ttlMs: 1000, now: () => t });
  inbox.add({ to: "a@x.co" }); t = 10; inbox.add({ to: "b@x.co" }); t = 20; inbox.add({ to: "c@x.co" });
  assert.deepEqual(inbox.list().map(m => m.to), ["c@x.co", "b@x.co"]);
  t = 5000;
  assert.equal(inbox.list().length, 0);
});

test("inbox page escapes message content", () => {
  const html = renderInboxPage([{ at: 0, to: "<script>x</script>@a.co", from: "f", subject: "s", text: "<img src=x>" }]);
  assert.ok(!html.includes("<script>x"));
  assert.ok(!html.includes("<img src=x>"));
});

/* Full flow over HTTP with the inbox provider; access check still applies. */
let server, base, inbox;
before(async () => {
  const cfg = loadConfig(ENV, { dev: true });
  inbox = createDevInbox();
  const service = createService({
    cfg, store: createMemoryStore(), log: quiet,
    checkAccess: async e => (e.endsWith("@acme.com") ? { allowed: true, company: "Acme" } : { allowed: false }),
    sendEmail: createEmailSender(cfg, { inbox }),
  });
  server = http.createServer(createApp({ service, legacyAppFile: path.join(root, "app", "index.html"), devInbox: inbox, log: quiet }));
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const post = (p, body, headers = {}) =>
  fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), redirect: "manual" });

test("http: different allowed addresses each get a code in /dev-inbox and can sign in", async () => {
  for (const email of ["melvin@acme.com", "venkat@acme.com"]) {
    assert.equal((await post("/api/send-otp", { email })).status, 200);
    const page = await fetch(base + "/dev-inbox");
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
    const code = inbox.list().find(m => m.to === email).text.match(/\b\d{6}\b/)[0];
    assert.match(await page.text(), new RegExp(code));
    const v = await post("/api/verify-otp", { email, otp: code });
    assert.equal(v.status, 200);
    const cookie = v.headers.get("set-cookie").split(";")[0];
    assert.equal((await fetch(base + "/app/", { headers: { cookie }, redirect: "manual" })).status, 200);
  }
});

test("http: unlisted email is still blocked and nothing reaches the inbox", async () => {
  const before = inbox.list().length;
  const r = await post("/api/send-otp", { email: "someone@gmail.com" });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, "not_registered");
  assert.equal(inbox.list().length, before);
});

test("http: /dev-inbox does not exist when the inbox provider is off", async () => {
  const s = http.createServer(createApp({ service: {}, legacyAppFile: "x", log: quiet }));
  await new Promise(r => s.listen(0, "127.0.0.1", r));
  try {
    assert.equal((await fetch(`http://127.0.0.1:${s.address().port}/dev-inbox`)).status, 404);
  } finally { s.close(); }
});
