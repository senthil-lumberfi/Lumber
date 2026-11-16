/* Resend delivery tests. fetch is faked: nothing leaves this machine, no email is sent. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, configProblems } from "../server/config.mjs";
import { createEmailSender, EmailError, checkResendSender } from "../server/email.mjs";
import { createMemoryStore } from "../server/store.mjs";
import { createService } from "../server/service.mjs";

const KEY = "re_TestKey_1234567890abcdef";
const BASE = {
  OTP_SECRET: "o".repeat(40), SESSION_SECRET: "s".repeat(40), ACCESS_SHEET_ID: "x".repeat(30),
  EMAIL_PROVIDER: "resend", RESEND_API_KEY: KEY, OTP_FROM_EMAIL: "Lumber Partner Hub <no-reply@partners.lumber-test.co>",
};
const resendCfg = (over = {}, dev = true) => loadConfig({ ...BASE, ...over }, { dev });

function fakeFetch(status, body) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
  return { impl, calls };
}

/* Capture console output to prove the code is never printed in resend mode. */
async function captureConsole(fn) {
  const lines = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(orig)) console[k] = (...a) => lines.push(a.join(" "));
  try { await fn(); } finally { Object.assign(console, orig); }
  return lines.join("\n");
}

test("resend: sends the code to the user via the Resend API", async () => {
  const { impl, calls } = fakeFetch(200, { id: "email_123" });
  const send = createEmailSender(resendCfg(), { fetchImpl: impl });
  const printed = await captureConsole(() => send("partner@acme.com", "482913"));

  assert.equal(calls.length, 1);
  const c = calls[0];
  assert.equal(c.url, "https://api.resend.com/emails");
  assert.equal(c.init.method, "POST");
  assert.equal(c.init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(c.body.from, BASE.OTP_FROM_EMAIL);
  assert.deepEqual(c.body.to, ["partner@acme.com"]);
  assert.match(c.body.subject, /verification code/i);
  assert.match(c.body.text, /482913/);
  assert.match(c.body.html, /482913/);
  assert.ok(!c.init.body.includes(KEY), "API key must only be in the Authorization header");
  assert.equal(printed, "", "resend mode must not print anything (no code in terminal)");
});

for (const [status, kind] of [[401, "config"], [403, "config"], [422, "config"], [429, "temporary"], [500, "temporary"]]) {
  test(`resend: HTTP ${status} -> EmailError(${kind}) without leaking key or code`, async () => {
    const { impl } = fakeFetch(status, { statusCode: status, name: "some_error", message: `bad thing with ${KEY}` });
    const send = createEmailSender(resendCfg(), { fetchImpl: impl });
    const err = await send("partner@acme.com", "482913").then(() => null, e => e);
    assert.ok(err instanceof EmailError);
    assert.equal(err.kind, kind);
    assert.match(err.message, new RegExp(`Resend ${status}`));
    assert.ok(!err.message.includes(KEY), "error must not contain the API key");
    assert.ok(!err.message.includes("482913"), "error must not contain the code");
  });
}

test("resend: network failure / timeout -> temporary EmailError", async () => {
  const send = createEmailSender(resendCfg(), { fetchImpl: async () => { throw Object.assign(new Error("x"), { name: "TimeoutError" }); } });
  const err = await send("partner@acme.com", "482913").then(() => null, e => e);
  assert.equal(err.kind, "temporary");
  assert.match(err.message, /timeout/);
});

test("resend: empty key at send time -> config error, never falls back to terminal", async () => {
  const { impl, calls } = fakeFetch(200, {});
  const send = createEmailSender(resendCfg({ RESEND_API_KEY: "" }), { fetchImpl: impl });
  let err;
  const printed = await captureConsole(async () => { err = await send("a@acme.com", "111111").then(() => null, e => e); });
  assert.equal(err.kind, "config");
  assert.equal(calls.length, 0);
  assert.equal(printed, "");
});

test("config: missing / malformed Resend key and placeholder sender are reported at startup", () => {
  assert.deepEqual(configProblems(resendCfg()), []);
  assert.ok(configProblems(resendCfg({ RESEND_API_KEY: "" })).some(p => p.startsWith("RESEND_API_KEY missing")));
  assert.ok(configProblems(resendCfg({ RESEND_API_KEY: "sk_live_123" })).some(p => p.includes('expected "re_')));
  assert.ok(configProblems(resendCfg({ OTP_FROM_EMAIL: "Lumber <no-reply@example.com>" })).some(p => p.includes("placeholder domain")));
  assert.ok(configProblems(resendCfg({ OTP_FROM_EMAIL: "not an address" })).some(p => p.startsWith("OTP_FROM_EMAIL")));
  assert.deepEqual(configProblems(resendCfg({ OTP_FROM_EMAIL: "onboarding@resend.dev" })), []);
  // Problems list names only — never the secret values.
  assert.ok(!configProblems(resendCfg({ RESEND_API_KEY: "sk_live_123" })).join().includes("sk_live_123"));
});

test("startup sender check: verified / missing / unverified / no permission (read-only GET)", async () => {
  const domains = data => async (url, init) => {
    assert.equal(url, "https://api.resend.com/domains");
    assert.equal(init.method, undefined, "must be a GET");
    return new Response(JSON.stringify({ data }), { status: 200 });
  };
  const cfg = resendCfg({ OTP_FROM_EMAIL: "Lumber <no-reply@lumberfi.com>" });
  assert.equal((await checkResendSender(cfg, domains([{ name: "lumberfi.com", status: "verified" }]))).ok, true);
  const missing = await checkResendSender(cfg, domains([{ name: "auth.lumberfi.com", status: "not_started" }]));
  assert.equal(missing.ok, false);
  assert.match(missing.message, /"lumberfi.com" is NOT in this Resend account.*auth\.lumberfi\.com \(not_started\)/);
  const pending = await checkResendSender(cfg, domains([{ name: "lumberfi.com", status: "pending" }]));
  assert.match(pending.message, /status is "pending", not verified/);
  const denied = await checkResendSender(cfg, async () => new Response(JSON.stringify({ message: `restricted ${KEY}` }), { status: 401 }));
  assert.equal(denied.ok, null);
  assert.ok(!denied.message.includes(KEY));
  assert.equal((await checkResendSender(resendCfg({ OTP_FROM_EMAIL: "onboarding@resend.dev" }), domains([]))).ok, false);
});

test("config: mock provider is refused outside dev", () => {
  assert.ok(configProblems(resendCfg({ EMAIL_PROVIDER: "mock" }, false)).some(p => p.includes("mock")));
});

/* Service level: provider outcome -> API response, limits and validation unchanged. */
function serviceWith(fetchImpl) {
  const cfg = resendCfg();
  const quiet = { warn() {}, error() {}, log() {} };
  return createService({
    cfg, store: createMemoryStore(), log: quiet,
    checkAccess: async () => ({ allowed: true, company: "Acme" }),
    sendEmail: createEmailSender(cfg, { fetchImpl }),
  });
}

test("service + resend success: 200, nothing secret in the response", async () => {
  const { impl, calls } = fakeFetch(200, { id: "email_1" });
  const r = await serviceWith(impl).sendOtp({ email: "partner@acme.com", ip: "1" });
  assert.equal(r.status, 200);
  const sent = calls[0].body.text.match(/\d{6}/)[0];
  const json = JSON.stringify(r);
  assert.ok(!json.includes(sent), "code must not be in the API response");
  assert.ok(!json.includes(KEY), "key must not be in the API response");
});

test("service + resend 403 (unverified sender): 502 email_not_configured, code unusable", async () => {
  const { impl } = fakeFetch(403, { name: "validation_error", message: "The domain is not verified" });
  const svc = serviceWith(impl);
  const r = await svc.sendOtp({ email: "partner@acme.com", ip: "1" });
  assert.equal(r.status, 502);
  assert.deepEqual(r.body, { error: "email_not_configured" });
  assert.equal((await svc.verifyOtp({ email: "partner@acme.com", otp: "123456" })).body.error, "no_active_code");
});

test("service + resend 500: 502 email_failed (user may retry after cooldown)", async () => {
  const { impl } = fakeFetch(500, { name: "internal_server_error" });
  const r = await serviceWith(impl).sendOtp({ email: "partner@acme.com", ip: "1" });
  assert.equal(r.status, 502);
  assert.deepEqual(r.body, { error: "email_failed" });
});
