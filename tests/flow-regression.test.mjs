/* Regression tests for two reported failures, run through the real API layers
   (not just the service functions):
     1. a code used after 60 s must be rejected ("expired"), never sign in;
     2. sign-in -> sign-out -> immediate new sign-in must send a fresh code.
   Local path: server/app.mjs over a real HTTP server with cookies.
   Vercel path: api/*.js handlers in a child process with a fake Upstash REST API
   (fetch intercept), a fake access sheet and stubbed SMTP. Controlled clock.
   No network, no real email, no code values printed. Run: npm test */
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadConfig } from "../server/config.mjs";
import { createMemoryStore } from "../server/store.mjs";
import { createService } from "../server/service.mjs";
import { createApp } from "../server/app.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const quiet = { warn() {}, error() {}, log() {} };
const EMAIL = "partner@acme.com";
const EMAIL_B = "other@acme.com";

/* ---------------- local server path ---------------- */
async function localServer() {
  let t = 1_800_000_000_000;
  const now = () => t;
  const cfg = loadConfig({
    OTP_SECRET: "o".repeat(40), SESSION_SECRET: "s".repeat(40),
    ACCESS_SHEET_ID: "x".repeat(30), OTP_FROM_EMAIL: "a@b.co", EMAIL_PROVIDER: "mock",
  }, { dev: true });
  const outbox = [];
  const service = createService({
    cfg, store: createMemoryStore(now), now, log: quiet,
    checkAccess: async e => (e === EMAIL ? { allowed: true, company: "Acme" } : { allowed: false }),
    sendEmail: async (to, otp) => { outbox.push(otp); },
  });
  const server = http.createServer(createApp({ service, legacyAppFile: path.join(root, "app", "index.html"), log: quiet }));
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let jar = "";
  async function call(p, method = "POST", body = {}) {
    const res = await fetch(base + p, { method, headers: { "Content-Type": "application/json", cookie: jar }, body: method === "POST" ? JSON.stringify(body) : undefined, redirect: "manual" });
    const cookies = res.headers.getSetCookie();
    for (const c of cookies) jar = /Max-Age=0/i.test(c) ? "" : c.split(";")[0];
    let data = null; try { data = await res.json(); } catch { /* not JSON */ }
    return { status: res.status, data, cookies };
  }
  return { call, outbox, advance: ms => { t += ms; }, jar: () => jar, close: () => server.close() };
}

test("local HTTP: code is accepted before 60 s and rejected after 60 s", async () => {
  const s = await localServer();
  try {
    let r = await s.call("/api/send-otp", "POST", { email: EMAIL });
    assert.equal(r.status, 200);
    assert.equal(r.data.expiresIn, 60);
    s.advance(61_000);
    r = await s.call("/api/verify-otp", "POST", { email: EMAIL, otp: s.outbox.at(-1) });
    assert.equal(r.status, 400);
    assert.equal(r.data.error, "expired");
    assert.equal(r.cookies.length, 0, "no session cookie for an expired code");
    assert.equal((await s.call("/api/session", "GET")).status, 401);

    s.advance(61_000); // cooldown over
    await s.call("/api/send-otp", "POST", { email: EMAIL });
    s.advance(59_000);
    r = await s.call("/api/verify-otp", "POST", { email: EMAIL, otp: s.outbox.at(-1) });
    assert.equal(r.status, 200, "still valid at 59 s");
  } finally { s.close(); }
});

test("local HTTP: sign-in, logout, immediate new sign-in sends a fresh code that works", async () => {
  const s = await localServer();
  try {
    await s.call("/api/send-otp", "POST", { email: EMAIL });
    const first = s.outbox.at(-1);
    assert.equal((await s.call("/api/verify-otp", "POST", { email: EMAIL, otp: first })).status, 200);
    assert.ok(s.jar(), "signed in");

    const out = await s.call("/api/logout");
    assert.match(out.cookies[0], /^lph_session=;.*Max-Age=0/);
    assert.equal(s.jar(), "");
    assert.equal((await s.call("/api/session", "GET")).status, 401);

    s.advance(2000);
    const again = await s.call("/api/send-otp", "POST", { email: EMAIL });
    assert.equal(again.status, 200, `new sign-in blocked: ${JSON.stringify(again.data)}`);
    assert.equal(s.outbox.length, 2, "a new email was sent");
    const second = s.outbox.at(-1);
    if (first !== second) assert.notEqual((await s.call("/api/verify-otp", "POST", { email: EMAIL, otp: first })).status, 200);
    assert.equal((await s.call("/api/verify-otp", "POST", { email: EMAIL, otp: second })).status, 200);
  } finally { s.close(); }
});

test("local HTTP: the same code works at 59 s, fails at 61 s, and stays invalid after a new code", async () => {
  const s = await localServer();
  try {
    await s.call("/api/send-otp", "POST", { email: EMAIL });
    const a = s.outbox.at(-1);
    s.advance(59_000);
    assert.equal((await s.call("/api/verify-otp", "POST", { email: EMAIL, otp: a })).status, 200, "same code at 59 s");
    await s.call("/api/logout");

    s.advance(1000);
    await s.call("/api/send-otp", "POST", { email: EMAIL });
    const b = s.outbox.at(-1);
    s.advance(61_000);
    const late = await s.call("/api/verify-otp", "POST", { email: EMAIL, otp: b });
    assert.deepEqual([late.status, late.data.error], [400, "expired"]);
    assert.equal(late.cookies.length, 0);

    await s.call("/api/send-otp", "POST", { email: EMAIL }); // new code C
    for (const old of [a, b]) {
      const r = await s.call("/api/verify-otp", "POST", { email: EMAIL, otp: old });
      if (old !== s.outbox.at(-1)) assert.notEqual(r.status, 200, "an old code never signs in");
    }
    assert.equal((await s.call("/api/session", "GET")).status, 401);
  } finally { s.close(); }
});

test("local HTTP: sign-in/sign-out cycles are never rate-limited (reported '24 minutes' case)", async () => {
  const s = await localServer();
  try {
    // 5 sign-ins 525 s apart, then a 6th sign-in 61 s after the last one
    // (old code: 429 hourly_limit, retryAfter 1439 s -> "try again in 24 minutes").
    for (let i = 0; i < 5; i++) {
      if (i) s.advance(525_000);
      assert.equal((await s.call("/api/send-otp", "POST", { email: EMAIL })).status, 200);
      assert.equal((await s.call("/api/verify-otp", "POST", { email: EMAIL, otp: s.outbox.at(-1) })).status, 200);
      await s.call("/api/logout");
    }
    s.advance(61_000);
    const sixth = await s.call("/api/send-otp", "POST", { email: EMAIL });
    assert.equal(sixth.status, 200, `blocked: ${JSON.stringify(sixth.data)}`);
    // And many more cycles in the same hour.
    for (let i = 0; i < 10; i++) {
      assert.equal((await s.call("/api/verify-otp", "POST", { email: EMAIL, otp: s.outbox.at(-1) })).status, 200);
      await s.call("/api/logout");
      s.advance(60_000);
      assert.equal((await s.call("/api/send-otp", "POST", { email: EMAIL })).status, 200, `cycle ${i + 7}`);
    }
  } finally { s.close(); }
});

test("local HTTP: unused (expired) codes count toward the per-email limit, with the right wait", async () => {
  const s = await localServer();
  try {
    const t0 = s.advance(0) ?? 0;
    for (let i = 0; i < 10; i++) {
      const r = await s.call("/api/send-otp", "POST", { email: EMAIL });
      assert.equal(r.status, 200, `send ${i + 1}`);
      s.advance(61_000); // code expires unused; cooldown passes
    }
    const blocked = await s.call("/api/send-otp", "POST", { email: EMAIL });
    assert.deepEqual([blocked.status, blocked.data.error], [429, "hourly_limit"]);
    // Oldest send was 10 x 61 s = 610 s ago -> 3600 - 610 = 2990 s left.
    assert.equal(blocked.data.retryAfter, 2990);
    assert.equal(s.outbox.length, 10, "no email for the blocked request");
    void t0;
  } finally { s.close(); }
});

test("local HTTP: per-IP limit (30/hour) reports its own error and the right wait", async () => {
  const s = await localServer();
  try {
    for (let i = 0; i < 30; i++) {
      const r = await s.call("/api/send-otp", "POST", { email: `nobody${i}@else.com` });
      assert.equal(r.status, 403);
      s.advance(10_000);
    }
    const r = await s.call("/api/send-otp", "POST", { email: EMAIL });
    assert.deepEqual([r.status, r.data.error], [429, "rate_limited"]);
    assert.equal(r.data.retryAfter, 3600 - 300, "oldest request was 300 s ago");
  } finally { s.close(); }
});

/* ---------------- Vercel path (api/*.js) ---------------- */
let vercelResult = null; // one child-process run shared by the Vercel tests
function vercelFlow() { return (vercelResult ??= runVercelFlow()); }
function runVercelFlow() {
  const nm = pathToFileURL(path.join(root, "node_modules", "nodemailer", "dist", "esm", "nodemailer.js")).href;
  const api = f => JSON.stringify(pathToFileURL(path.join(root, "api", f)).href);
  const script = `
    let T = 1_800_000_000_000; Date.now = () => T;
    const EMAIL = ${JSON.stringify(EMAIL)};
    const EMAIL_B = ${JSON.stringify(EMAIL_B)};
    const kv = new Map();
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(String(url));
      if (u.hostname === "docs.google.com") {
        const tq = u.searchParams.get("tq") || "";
        const hit = [EMAIL, EMAIL_B].find(e => tq.includes(e));
        const rows = hit ? [{ c: [{ v: hit }, { v: "Acme" }, { v: "yes" }] }] : [];
        return new Response("x(" + JSON.stringify({ status: "ok", table: { rows } }) + ")");
      }
      if (u.hostname !== "fake-upstash.test") throw new Error("unexpected network call");
      const b64 = String(new Headers(init.headers).get("upstash-encoding") || "").toLowerCase() === "base64";
      const enc = v => (b64 && typeof v === "string" ? Buffer.from(v).toString("base64") : v);
      const run = c => {
        const n = String(c[0]).toLowerCase();
        if (n === "get") return { result: enc(kv.has(c[1]) ? kv.get(c[1]) : null) };
        if (n === "eval") { const [, , , k, oldRaw, newRaw, absent] = c; const cur = kv.has(k) ? kv.get(k) : absent; if (cur === oldRaw) { kv.set(k, newRaw); return { result: 1 }; } return { result: 0 }; }
        return { error: "ERR unsupported" };
      };
      const body = JSON.parse(init.body);
      return new Response(JSON.stringify(u.pathname.endsWith("/pipeline") ? body.map(run) : run(body)), { headers: { "content-type": "application/json" } });
    };
    const codes = [];
    const nodemailer = (await import(${JSON.stringify(nm)})).default;
    nodemailer.createTransport = () => ({ sendMail: async m => { codes.push(m.text.match(/\\b\\d{6}\\b/)[0]); return {}; } });
    const h = {
      send: (await import(${api("send-otp.js")})).default, verify: (await import(${api("verify-otp.js")})).default,
      logout: (await import(${api("logout.js")})).default, session: (await import(${api("session.js")})).default,
    };
    let jar = "";
    async function call(fn, method, body) {
      const res = { code: 0, data: null, hdr: {}, headersSent: false, setHeader(k, v) { this.hdr[k.toLowerCase()] = v; },
        status(c) { this.code = c; return this; }, json(d) { this.data = d; this.headersSent = true; } };
      await fn({ method, body, headers: { host: "partners.test", "x-forwarded-proto": "https", "x-forwarded-for": "198.51.100.7", cookie: jar } }, res);
      const set = [].concat(res.hdr["set-cookie"] || []);
      for (const c of set) jar = /Max-Age=0/i.test(c) ? "" : c.split(";")[0];
      return { status: res.code, error: res.data?.error ?? null, retryAfter: res.data?.retryAfter, expiresIn: res.data?.expiresIn, cleared: set.some(c => /Max-Age=0/.test(c)), session: set.some(c => /lph_session=v1/.test(c)) };
    }
    const out = {};
    // 1. expiry
    out.send1 = await call(h.send, "POST", { email: EMAIL });
    const rec = [...kv.values()].map(v => JSON.parse(v)).find(r => "challengeId" in r);
    out.storedTtlSec = (rec.expiresAt - T) / 1000;
    T += 61_000;
    out.verifyLate = await call(h.verify, "POST", { email: EMAIL, otp: codes.at(-1) });
    out.sessionAfterLate = await call(h.session, "GET");
    // 2. sign-in, logout, immediate new sign-in
    T += 61_000;
    await call(h.send, "POST", { email: EMAIL });
    T += 59_000;
    out.verifyAt59 = await call(h.verify, "POST", { email: EMAIL, otp: codes.at(-1) });
    out.logout = await call(h.logout, "POST", {});
    out.sessionAfterLogout = await call(h.session, "GET");
    T += 2000;
    const before = codes.length;
    out.sendAfterLogout = await call(h.send, "POST", { email: EMAIL });
    out.emailsAfterLogout = codes.length - before;
    out.verifyNew = await call(h.verify, "POST", { email: EMAIL, otp: codes.at(-1) });
    out.oldAfterNew = await call(h.verify, "POST", { email: EMAIL, otp: codes.at(-2) === codes.at(-1) ? "000000" : codes.at(-2) });
    await call(h.logout, "POST", {});

    // 3. reported "24 minutes": 5 sign-ins 9 min apart, then immediately again
    kv.clear(); T += 2 * 3600_000;
    for (let i = 0; i < 5; i++) {
      if (i) T += 525_000;
      await call(h.send, "POST", { email: EMAIL });
      await call(h.verify, "POST", { email: EMAIL, otp: codes.at(-1) });
      await call(h.logout, "POST", {});
    }
    T += 61_000;
    const sixth = await call(h.send, "POST", { email: EMAIL });
    out.sixthSignIn = { ...sixth, retryAfter: sixth.retryAfter };

    // 4. unused codes: 10 allowed per hour, the 11th is blocked with the right wait
    kv.clear(); T += 2 * 3600_000;
    out.expiredSends = [];
    for (let i = 0; i < 10; i++) { out.expiredSends.push((await call(h.send, "POST", { email: EMAIL })).status); T += 61_000; }
    out.eleventh = await call(h.send, "POST", { email: EMAIL });

    // 5. restart sign-in: A -> back -> B -> back -> A again, all within 60 s
    kv.clear(); T += 2 * 3600_000;
    out.restartA1 = await call(h.send, "POST", { email: EMAIL, intent: "start" });
    const codeA1 = codes.at(-1);
    T += 5000;
    out.restartB = await call(h.send, "POST", { email: EMAIL_B, intent: "start" });
    T += 5000;
    const n = codes.length;
    out.restartA2 = await call(h.send, "POST", { email: EMAIL, intent: "start" });
    out.restartA2Emails = codes.length - n;
    const codeA2 = codes.at(-1);
    out.resendWithinCooldown = await call(h.send, "POST", { email: EMAIL }); // Resend button: no intent
    out.oldCodeAfterRestart = await call(h.verify, "POST", { email: EMAIL, otp: codeA1 === codeA2 ? "000000" : codeA1 });
    out.newCodeAfterRestart = await call(h.verify, "POST", { email: EMAIL, otp: codeA2 });
    process.stdout.write("RESULT " + JSON.stringify(out) + "\\n");`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(KV_|UPSTASH_|OTP_|SESSION_|SMTP_|EMAIL_|ACCESS_)/.test(k)));
  Object.assign(env, {
    OTP_SECRET: "o".repeat(40), SESSION_SECRET: "s".repeat(40), ACCESS_SHEET_ID: "x".repeat(30),
    EMAIL_PROVIDER: "smtp", SMTP_HOST: "smtp.fake.test", SMTP_PORT: "465", SMTP_USER: "sender@fake.test",
    SMTP_PASS: "fake-pass", OTP_FROM_EMAIL: "Hub <sender@fake.test>",
    KV_REST_API_URL: "https://fake-upstash.test", KV_REST_API_TOKEN: "fake-token",
  });
  const stdout = execFileSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return JSON.parse(stdout.split("\n").find(l => l.startsWith("RESULT ")).slice(7));
}

test("vercel api/*.js + Upstash: 60 s expiry and immediate sign-in after logout", () => {
  const r = vercelFlow();
  // Issue 1
  assert.equal(r.send1.status, 200);
  assert.equal(r.send1.expiresIn, 60);
  assert.equal(r.storedTtlSec, 60, "expiresAt stored in Upstash is issue time + 60 s");
  assert.deepEqual([r.verifyLate.status, r.verifyLate.error], [400, "expired"]);
  assert.equal(r.sessionAfterLate.status, 401, "expired code created no session");
  assert.equal(r.verifyAt59.status, 200, "valid at 59 s");
  // Issue 2
  assert.equal(r.logout.cleared, true, "logout clears the cookie");
  assert.equal(r.sessionAfterLogout.status, 401);
  assert.equal(r.sendAfterLogout.status, 200, `new sign-in blocked: ${r.sendAfterLogout.error}`);
  assert.equal(r.emailsAfterLogout, 1);
  assert.equal(r.verifyNew.status, 200);
  assert.equal(r.verifyLate.session, false, "expired code set no session cookie");
  assert.notEqual(r.oldAfterNew.status, 200, "an old code never signs in");
  // Issue 2: "Too many codes requested ... 24 minutes" after repeated sign-ins
  assert.equal(r.sixthSignIn.status, 200, `6th sign-in blocked: ${r.sixthSignIn.error} retryAfter=${r.sixthSignIn.retryAfter}s`);
  // Unused codes still count: 10 per hour, then the real remaining wait
  assert.deepEqual(r.expiredSends, Array(10).fill(200));
  assert.deepEqual([r.eleventh.status, r.eleventh.error, r.eleventh.retryAfter], [429, "hourly_limit", 2990]);
});

test("vercel api/*.js + Upstash: restarting sign-in with the same email issues a new code; Resend keeps the cooldown", () => {
  const r = vercelFlow();
  assert.equal(r.restartA1.status, 200);
  assert.equal(r.restartB.status, 200);
  assert.equal(r.restartA2.status, 200, `same email re-entered was blocked: ${r.restartA2.error} retryAfter=${r.restartA2.retryAfter}s`);
  assert.equal(r.restartA2Emails, 1, "a fresh code was emailed");
  assert.deepEqual([r.resendWithinCooldown.status, r.resendWithinCooldown.error], [429, "cooldown"], "Resend within 60 s is still held");
  assert.notEqual(r.oldCodeAfterRestart.status, 200, "the previous code is invalidated");
  assert.equal(r.newCodeAfterRestart.status, 200, "the new code is the valid one");
});
