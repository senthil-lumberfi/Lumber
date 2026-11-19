/* Unit tests for the OTP/session service. Fake clock, fake access list, captured
   email: no network, no real email. Run: npm test */
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../server/config.mjs";
import { createMemoryStore } from "../server/store.mjs";
import { createService } from "../server/service.mjs";
import { signSession, verifySession } from "../server/session.mjs";
import { hashOtp } from "../server/crypto.mjs";

const quiet = { warn() {}, error() {}, log() {} };

function setup({ access, emailFails = false } = {}) {
  let t = 1_700_000_000_000;
  const clock = { now: () => t, advance: ms => { t += ms; } };
  const cfg = loadConfig({
    OTP_SECRET: "o".repeat(40), SESSION_SECRET: "s".repeat(40),
    ACCESS_SHEET_ID: "x".repeat(30), OTP_FROM_EMAIL: "a@b.co", EMAIL_PROVIDER: "mock",
  }, { dev: true });
  const outbox = [];
  const store = createMemoryStore(clock.now);
  const accessFn = access || (async e => (e === "partner@acme.com" ? { allowed: true, company: "Acme" } : { allowed: false }));
  const svc = createService({
    cfg, store, now: clock.now, log: quiet,
    checkAccess: accessFn,
    sendEmail: async (to, otp) => { if (emailFails) throw new Error("provider down"); outbox.push({ to, otp }); },
  });
  const lastCode = () => outbox[outbox.length - 1].otp;
  return { svc, cfg, clock, outbox, store, lastCode };
}
const E = "partner@acme.com";
const wrong = code => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

test("invalid email is rejected before any lookup", async () => {
  const { svc, outbox } = setup();
  for (const bad of ["", "no-at", "a@b", "x'@y.com", "a b@c.com"]) {
    const r = await svc.sendOtp({ email: bad, ip: "1" });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "invalid_email");
  }
  assert.equal(outbox.length, 0);
});

test("unregistered email gets 403 and no email", async () => {
  const { svc, outbox } = setup();
  const r = await svc.sendOtp({ email: "stranger@else.com", ip: "1" });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "not_registered");
  assert.equal(outbox.length, 0);
});

test("registered email gets a 6-digit code; only an HMAC is stored", async () => {
  const { svc, outbox, store, cfg } = setup();
  const r = await svc.sendOtp({ email: "  Partner@ACME.com ", ip: "1" });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.expiresIn, r.body.resendIn], [60, 60]);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].to, E);
  assert.match(outbox[0].otp, /^\d{6}$/);
  // Nothing in the store contains the plaintext code.
  const { storeKey } = await import("../server/crypto.mjs");
  const rec = await store.get(storeKey(cfg.otpSecret, "otp", E));
  assert.ok(!JSON.stringify(rec).includes(outbox[0].otp));
  assert.equal(rec.hash, hashOtp(cfg.otpSecret, E, rec.challengeId, outbox[0].otp));
});

test("correct code signs in, sets a session, and cannot be reused", async () => {
  const { svc, lastCode, cfg, clock } = setup();
  await svc.sendOtp({ email: E, ip: "1" });
  const code = lastCode();
  const ok = await svc.verifyOtp({ email: E, otp: code });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.company, "Acme");
  assert.ok(ok.setSession.token);
  assert.equal(verifySession(ok.setSession.token, cfg.sessionSecret, clock.now()).sub, E);

  const again = await svc.verifyOtp({ email: E, otp: code });
  assert.equal(again.status, 400);
  assert.equal(again.body.error, "no_active_code");
});

test("wrong code reports attempts left; 5th wrong burns the code", async () => {
  const { svc, lastCode } = setup();
  await svc.sendOtp({ email: E, ip: "1" });
  const bad = wrong(lastCode());
  for (let left = 4; left >= 1; left--) {
    const r = await svc.verifyOtp({ email: E, otp: bad });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "incorrect");
    assert.equal(r.body.attemptsLeft, left);
  }
  const fifth = await svc.verifyOtp({ email: E, otp: bad });
  assert.equal(fifth.status, 429);
  assert.equal(fifth.body.error, "too_many_attempts");
  // Even the right code is now useless.
  const right = await svc.verifyOtp({ email: E, otp: lastCode() });
  assert.equal(right.body.error, "no_active_code");
});

test("parallel wrong guesses cannot exceed the attempt limit", async () => {
  const { svc, lastCode } = setup();
  await svc.sendOtp({ email: E, ip: "1" });
  const bad = wrong(lastCode());
  const rs = await Promise.all(Array.from({ length: 12 }, () => svc.verifyOtp({ email: E, otp: bad })));
  assert.equal(rs.filter(r => r.body.error === "incorrect").length, 4);
  assert.equal(rs.filter(r => r.body.error === "too_many_attempts").length, 1);
  const r = await svc.verifyOtp({ email: E, otp: lastCode() });
  assert.notEqual(r.status, 200);
});

test("code works just before 60 seconds", async () => {
  const { svc, lastCode, clock } = setup();
  await svc.sendOtp({ email: E, ip: "1" });
  clock.advance(60_000 - 1);
  const r = await svc.verifyOtp({ email: E, otp: lastCode() });
  assert.equal(r.status, 200);
  assert.ok(r.setSession);
});

test("code is rejected at exactly 60 seconds and can never sign in afterwards", async () => {
  const { svc, lastCode, clock } = setup();
  await svc.sendOtp({ email: E, ip: "1" });
  const code = lastCode();
  clock.advance(60_000);
  const r = await svc.verifyOtp({ email: E, otp: code });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "expired");
  assert.equal(r.setSession, undefined);
  // Still useless later (e.g. the OTP screen was left open).
  clock.advance(5 * 60_000);
  const later = await svc.verifyOtp({ email: E, otp: code });
  assert.notEqual(later.status, 200);
  assert.equal(later.setSession, undefined);
});

test("sign-in, sign-out, immediate new sign-in: new code is sent at once and works", async () => {
  const { svc, lastCode, outbox } = setup();
  await svc.sendOtp({ email: E, ip: "1" });
  const first = lastCode();
  assert.equal((await svc.verifyOtp({ email: E, otp: first })).status, 200);
  // (sign-out only clears the cookie; no server wait is involved)

  const again = await svc.sendOtp({ email: E, ip: "1" });
  assert.equal(again.status, 200, "no cooldown after a completed sign-in");
  assert.equal(outbox.length, 2);
  const second = lastCode();
  if (first !== second) {
    assert.notEqual((await svc.verifyOtp({ email: E, otp: first })).status, 200, "old code can't be reused");
  }
  assert.equal((await svc.verifyOtp({ email: E, otp: second })).status, 200);
});

test("repeated sign-in/sign-out cycles are not blocked by the hourly send limit", async () => {
  const { svc, lastCode } = setup();
  for (let i = 0; i < 8; i++) {
    assert.equal((await svc.sendOtp({ email: E, ip: "1" })).status, 200, `send #${i + 1}`);
    assert.equal((await svc.verifyOtp({ email: E, otp: lastCode() })).status, 200, `sign-in #${i + 1}`);
  }
});

test("cooldown still applies to resends of an outstanding or burned code", async () => {
  const { svc, lastCode } = setup();
  await svc.sendOtp({ email: E, ip: "1" });
  assert.equal((await svc.sendOtp({ email: E, ip: "1" })).body.error, "cooldown");
  for (let i = 0; i < 5; i++) await svc.verifyOtp({ email: E, otp: wrong(lastCode()) }); // burn it
  assert.equal((await svc.sendOtp({ email: E, ip: "1" })).body.error, "cooldown");
});

test("resend: 60s cooldown, new code invalidates the old one", async () => {
  const { svc, lastCode, clock } = setup();
  await svc.sendOtp({ email: E, ip: "1" });
  const first = lastCode();
  clock.advance(30_000);
  const early = await svc.sendOtp({ email: E, ip: "1" });
  assert.equal(early.status, 429);
  assert.equal(early.body.error, "cooldown");
  assert.equal(early.body.retryAfter, 30);

  clock.advance(30_000);
  const again = await svc.sendOtp({ email: E, ip: "1" });
  assert.equal(again.status, 200);
  const second = lastCode();
  if (first !== second) {
    const old = await svc.verifyOtp({ email: E, otp: first });
    assert.equal(old.body.error, "incorrect");
  }
  assert.equal((await svc.verifyOtp({ email: E, otp: second })).status, 200);
});

test("max 10 sends per hour per email", async () => {
  const { svc, clock } = setup();
  for (let i = 0; i < 10; i++) {
    assert.equal((await svc.sendOtp({ email: E, ip: "1" })).status, 200);
    clock.advance(61_000);
  }
  const eleventh = await svc.sendOtp({ email: E, ip: "1" });
  assert.equal(eleventh.status, 429);
  assert.equal(eleventh.body.error, "hourly_limit");
  clock.advance(60 * 60 * 1000);
  assert.equal((await svc.sendOtp({ email: E, ip: "1" })).status, 200);
});

test("access sheet unavailable -> 503, no email", async () => {
  const { svc, outbox } = setup({ access: async () => { throw new Error("timeout"); } });
  const r = await svc.sendOtp({ email: E, ip: "1" });
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "access_check_unavailable");
  assert.equal(outbox.length, 0);
});

test("email provider failure -> 502 and the undelivered code is unusable", async () => {
  const { svc } = setup({ emailFails: true });
  const r = await svc.sendOtp({ email: E, ip: "1" });
  assert.equal(r.status, 502);
  assert.equal(r.body.error, "email_failed");
  const v = await svc.verifyOtp({ email: E, otp: "123456" });
  assert.equal(v.body.error, "no_active_code");
});

test("verify rejects malformed input", async () => {
  const { svc } = setup();
  for (const otp of ["", "12345", "1234567", "abcdef", "12 456"]) {
    assert.equal((await svc.verifyOtp({ email: E, otp })).body.error, "invalid_input");
  }
});

test("session: valid, tampered, expired", async () => {
  const { svc, lastCode, clock, cfg } = setup();
  await svc.sendOtp({ email: E, ip: "1" });
  const { setSession } = await svc.verifyOtp({ email: E, otp: lastCode() });

  const ok = await svc.getSession(setSession.token);
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.body.authenticated, ok.body.email, ok.body.company], [true, E, "Acme"]);

  const [v, body, sig] = setSession.token.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url")), sub: "evil@x.com" })).toString("base64url");
  assert.equal((await svc.getSession(`${v}.${forged}.${sig}`)).status, 401);
  assert.equal((await svc.getSession(signSession({ sub: E, exp: clock.now() + 1e6 }, "wrong-secret-".repeat(4)))).status, 401);
  assert.equal((await svc.getSession("")).status, 401);

  clock.advance(cfg.sessionTtlMs);
  const expired = await svc.getSession(setSession.token);
  assert.equal(expired.status, 401);
  assert.equal(expired.clearSession, true);
});

test("session re-check: removed partner loses access; sheet outage keeps session", async () => {
  let mode = "allowed";
  const { svc, lastCode, clock, cfg } = setup({
    access: async () => {
      if (mode === "down") throw new Error("down");
      return mode === "allowed" ? { allowed: true, company: "Acme" } : { allowed: false };
    },
  });
  await svc.sendOtp({ email: E, ip: "1" });
  const { setSession } = await svc.verifyOtp({ email: E, otp: lastCode() });

  clock.advance(cfg.accessRecheckMs);
  mode = "down";
  assert.equal((await svc.getSession(setSession.token)).status, 200);

  mode = "removed";
  const r = await svc.getSession(setSession.token);
  assert.equal(r.status, 401);
  assert.equal(r.body.reason, "access_revoked");
});

test("per-IP limit across many emails", async () => {
  const { svc } = setup({ access: async () => ({ allowed: true, company: "" }) });
  for (let i = 0; i < 30; i++) assert.equal((await svc.sendOtp({ email: `u${i}@acme.com`, ip: "9.9.9.9" })).status, 200);
  const r = await svc.sendOtp({ email: "u99@acme.com", ip: "9.9.9.9" });
  assert.equal(r.status, 429);
  assert.equal(r.body.error, "rate_limited");
});
