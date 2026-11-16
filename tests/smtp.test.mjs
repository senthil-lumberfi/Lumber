/* SMTP provider tests. The transport is faked: no connection is made, no email is sent. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, configProblems } from "../server/config.mjs";
import { createEmailSender, EmailError, checkSmtpLogin } from "../server/email.mjs";
import { createMemoryStore } from "../server/store.mjs";
import { createService } from "../server/service.mjs";

const PASS = "app-pass-SECRET-123";
const BASE = {
  OTP_SECRET: "o".repeat(40), SESSION_SECRET: "s".repeat(40), ACCESS_SHEET_ID: "x".repeat(30),
  EMAIL_PROVIDER: "smtp", SMTP_HOST: "smtppro.zoho.com", SMTP_PORT: "465",
  SMTP_USER: "sender@acme-test.co", SMTP_PASS: PASS, OTP_FROM_EMAIL: "Lumber Partner Hub <sender@acme-test.co>",
};
const cfgOf = (over = {}) => loadConfig({ ...BASE, ...over }, { dev: true });

function fakeTransport({ sendErr, verifyErr } = {}) {
  const sent = [];
  return {
    sent,
    async sendMail(m) { if (sendErr) throw sendErr; sent.push(m); return { messageId: "x" }; },
    async verify() { if (verifyErr) throw verifyErr; return true; },
  };
}
const smtpErr = (responseCode, response, code) => Object.assign(new Error(response), { responseCode, response, code });

async function captureConsole(fn) {
  const lines = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(orig)) console[k] = (...a) => lines.push(a.join(" "));
  try { await fn(); } finally { Object.assign(console, orig); }
  return lines.join("\n");
}

test("smtp: sends from OTP_FROM_EMAIL to the entered address, prints nothing", async () => {
  const t = fakeTransport();
  const send = createEmailSender(cfgOf(), { smtpTransport: t });
  const printed = await captureConsole(() => send("melvin@acme.com", "482913"));
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].from, BASE.OTP_FROM_EMAIL);
  assert.equal(t.sent[0].to, "melvin@acme.com");
  assert.match(t.sent[0].subject, /verification code/i);
  assert.match(t.sent[0].text, /482913/);
  assert.match(t.sent[0].html, /482913/);
  assert.equal(printed, "");
});

for (const [err, kind] of [
  [smtpErr(535, "535 Authentication Failed", "EAUTH"), "config"],
  [smtpErr(553, "553 Sender is not allowed to relay through this MTA", "EENVELOPE"), "config"],
  [smtpErr(550, "550 5.4.6 Unusual sending activity detected", "EMESSAGE"), "config"],
  [smtpErr(421, "421 Service not available", "EPROTOCOL"), "temporary"],
  [smtpErr(0, "connect ETIMEDOUT", "ETIMEDOUT"), "temporary"],
  [smtpErr(0, "Connection closed", "ECONNECTION"), "temporary"],
]) {
  test(`smtp: ${err.code} ${err.responseCode || ""} -> ${kind}, no password or code in the error`, async () => {
    const leaky = Object.assign(err, { response: `${err.response} ${PASS} 482913` });
    const send = createEmailSender(cfgOf(), { smtpTransport: fakeTransport({ sendErr: leaky }) });
    const e = await send("melvin@acme.com", "482913").then(() => null, x => x);
    assert.ok(e instanceof EmailError);
    assert.equal(e.kind, kind);
    assert.match(e.message, /^SMTP /);
    assert.ok(!e.message.includes(PASS));
    assert.ok(!e.message.includes("482913"));
  });
}

test("smtp: missing settings are startup problems; no fallback at send time", async () => {
  assert.deepEqual(configProblems(cfgOf()), []);
  assert.ok(configProblems(cfgOf({ SMTP_PASS: "" })).some(p => p.startsWith("SMTP_PASS missing")));
  assert.ok(configProblems(cfgOf({ SMTP_HOST: "" })).some(p => p.startsWith("SMTP_HOST")));
  assert.ok(configProblems(cfgOf({ SMTP_USER: "nope" })).some(p => p.startsWith("SMTP_USER")));
  assert.ok(configProblems(cfgOf({ SMTP_PORT: "25" })).some(p => p.startsWith("SMTP_PORT")));
  assert.ok(!configProblems(cfgOf({ SMTP_PORT: "25" })).join().includes(PASS));

  const t = fakeTransport();
  const send = createEmailSender(cfgOf({ SMTP_PASS: "" }), { smtpTransport: t });
  let err;
  const printed = await captureConsole(async () => { err = await send("a@acme.com", "111111").catch(x => x); });
  assert.equal(err.kind, "config");
  assert.equal(t.sent.length, 0);
  assert.equal(printed, "");
});

test("smtp login check: verify only (never sendMail), reports failure without the password", async () => {
  const ok = fakeTransport();
  const r = await checkSmtpLogin(cfgOf(), ok);
  assert.equal(r.ok, true);
  assert.equal(ok.sent.length, 0);
  assert.match(r.message, /logged in as sender@acme-test\.co/);

  const alias = await checkSmtpLogin(cfgOf({ OTP_FROM_EMAIL: "other@acme-test.co" }), fakeTransport());
  assert.match(alias.message, /differs from SMTP_USER/);

  const bad = await checkSmtpLogin(cfgOf(), fakeTransport({ verifyErr: smtpErr(535, `535 Authentication Failed ${PASS}`, "EAUTH") }));
  assert.equal(bad.ok, false);
  assert.match(bad.message, /login rejected/);
  assert.ok(!bad.message.includes(PASS));
});

test("service + smtp: allowed user 200; unlisted user blocked before any send; 535 -> email_not_configured", async () => {
  const mk = transport => createService({
    cfg: cfgOf(), store: createMemoryStore(), log: { warn() {}, error() {}, log() {} },
    checkAccess: async e => (e.endsWith("@acme.com") ? { allowed: true, company: "Acme" } : { allowed: false }),
    sendEmail: createEmailSender(cfgOf(), { smtpTransport: transport }),
  });
  const t = fakeTransport();
  const svc = mk(t);
  assert.equal((await svc.sendOtp({ email: "melvin@acme.com", ip: "1" })).status, 200);
  assert.equal((await svc.sendOtp({ email: "x@gmail.com", ip: "1" })).body.error, "not_registered");
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].to, "melvin@acme.com");

  const r = await mk(fakeTransport({ sendErr: smtpErr(535, "535 Authentication Failed", "EAUTH") })).sendOtp({ email: "melvin@acme.com", ip: "1" });
  assert.equal(r.status, 502);
  assert.deepEqual(r.body, { error: "email_not_configured" });
});
