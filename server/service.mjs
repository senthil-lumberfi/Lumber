/* OTP + session business logic. Pure: no HTTP, no globals. Every dependency is
   injected, so tests can use a fake clock, fake access list and captured email. */
import { generateOtp, hashOtp, newId, safeEqual, storeKey } from "./crypto.mjs";
import { signSession, verifySession } from "./session.mjs";
import { EMAIL_RE } from "./access.mjs";

const HOUR = 3600 * 1000;

const result = (status, body, extra = {}) => ({ status, body, ...extra });

export function createService({ cfg, store, sendEmail, checkAccess, now = Date.now, log = console }) {
  // Every read-modify-write goes through store.update(), which is atomic per key
  // (a mutex in the memory store; compare-and-set writes in the Redis store), so
  // parallel requests - even on different servers - can't double-spend attempts
  // or bypass the cooldown. Update callbacks may be re-run, so they are pure.

  const normEmail = e => String(e || "").trim().toLowerCase();
  const otpKey = email => storeKey(cfg.otpSecret, "otp", email);
  const ipKey = ip => storeKey(cfg.otpSecret, "ip", ip || "unknown");
  // Added only to errors that tell the user to get in touch.
  const contact = () => (cfg.contactEmail ? { contact: cfg.contactEmail } : {});

  function issueSession(email, company, t, exp) {
    const payload = { v: 1, sub: email, co: company || "", iat: t, exp: exp ?? t + cfg.sessionTtlMs, chk: t };
    return { token: signSession(payload, cfg.sessionSecret), payload };
  }

  /* ---------- POST /api/send-otp ----------
     intent "start" = a fresh sign-in from the email screen; anything else
     (including missing) = a resend from the code screen. Only a resend is held
     by the 60 s per-email cooldown. Both always count toward the per-email
     hourly limit and the per-IP limit, and a new code always replaces the old. */
  async function sendOtp({ email, ip, intent }) {
    email = normEmail(email);
    const freshStart = intent === "start";
    if (!EMAIL_RE.test(email) || email.length > 254) {
      return result(400, { error: "invalid_email" });
    }

    // Per-IP ceiling across all emails (anti-spam), counted before the sheet lookup.
    const ipLimited = await store.update(ipKey(ip), rec => {
      const t = now();
      const sends = (rec?.sends || []).filter(s => t - s < HOUR);
      if (sends.length >= cfg.maxSendsPerIpPerHour) {
        return { result: Math.ceil((sends[0] + HOUR - t) / 1000) };
      }
      return { result: 0, write: { value: { sends: [...sends, t] }, ttlMs: HOUR } };
    });
    if (ipLimited) return result(429, { error: "rate_limited", retryAfter: ipLimited });

    let access;
    try {
      access = await checkAccess(email);
    } catch (err) {
      log.warn("[send-otp] access check failed:", err.message);
      return result(503, { error: "access_check_unavailable" });
    }
    if (!access.allowed) return result(403, { error: "not_registered", ...contact() });

    const key = otpKey(email);
    // Made once, outside the update callback, so a retried callback reuses them.
    const otp = generateOtp();
    const challengeId = newId();
    const hash = hashOtp(cfg.otpSecret, email, challengeId, otp); // only the HMAC is stored

    // Store first, then send: a new code always invalidates the previous one.
    const issued = await store.update(key, rec => {
      // Our own write already landed (a storage retry after a lost response).
      if (rec?.challengeId === challengeId) return { result: { sendsUsed: rec.sends.length } };

      const t = now();
      const sends = (rec?.sends || []).filter(s => t - s < HOUR);

      // The resend cooldown only applies to a resend of an outstanding challenge.
      // Once a code has been used to sign in (usedAt), or when the user restarts
      // sign-in from the email screen, a new code may be issued immediately.
      const lastSend = sends.length ? sends[sends.length - 1] : 0;
      if (lastSend && !rec?.usedAt && !freshStart && t - lastSend < cfg.resendCooldownMs) {
        return { result: { blocked: result(429, { error: "cooldown", retryAfter: Math.ceil((lastSend + cfg.resendCooldownMs - t) / 1000) }) } };
      }
      if (sends.length >= cfg.maxSendsPerHour) {
        return { result: { blocked: result(429, { error: "hourly_limit", retryAfter: Math.ceil((sends[0] + HOUR - t) / 1000) }) } };
      }

      const next = {
        challengeId,
        hash,
        expiresAt: t + cfg.otpTtlMs,
        attempts: 0,
        company: access.company || "",
        sends: [...sends, t], // a send attempt counts toward the limits even if delivery fails
      };
      return { result: { sendsUsed: next.sends.length }, write: { value: next, ttlMs: HOUR } };
    });
    if (issued.blocked) return issued.blocked;

    try {
      await sendEmail(email, otp);
    } catch (err) {
      // err.message is safe to log (no key, no code); the browser only gets a generic code.
      const misconfigured = err.kind === "config";
      (misconfigured ? log.error : log.warn)(`[send-otp] email delivery failed${misconfigured ? " (CONFIGURATION)" : ""}:`, err.message);
      // Cancel this code (only if no newer code replaced it). Send history is kept.
      try {
        await store.update(key, rec => (rec?.challengeId === challengeId && rec.hash
          ? { result: null, write: { value: { ...rec, hash: null, expiresAt: 0 }, ttlMs: HOUR } }
          : { result: null }));
      } catch (e) {
        log.warn("[send-otp] could not cancel undelivered code (it still expires normally):", e.message);
      }
      return result(502, misconfigured ? { error: "email_not_configured", ...contact() } : { error: "email_failed" });
    }

    return result(200, {
      ok: true,
      expiresIn: Math.round(cfg.otpTtlMs / 1000),
      resendIn: Math.round(cfg.resendCooldownMs / 1000),
      sendsLeft: cfg.maxSendsPerHour - issued.sendsUsed,
    });
  }

  /* ---------- POST /api/verify-otp ---------- */
  async function verifyOtp({ email, otp }) {
    email = normEmail(email);
    otp = String(otp ?? "").trim();
    if (!EMAIL_RE.test(email) || !/^\d{6}$/.test(otp)) return result(400, { error: "invalid_input" });

    const write = value => ({ value, ttlMs: HOUR });
    return store.update(otpKey(email), rec => {
      const t = now();
      if (!rec || !rec.hash) return { result: result(400, { error: "no_active_code" }) };

      if (t >= rec.expiresAt) {
        return { result: result(400, { error: "expired" }), write: write({ ...rec, hash: null }) };
      }
      if (rec.attempts >= cfg.maxAttempts) {
        return { result: result(429, { error: "too_many_attempts" }), write: write({ ...rec, hash: null }) };
      }

      const ok = safeEqual(hashOtp(cfg.otpSecret, email, rec.challengeId, otp), rec.hash);
      if (!ok) {
        const attempts = rec.attempts + 1;
        const left = cfg.maxAttempts - attempts;
        if (left <= 0) {
          return { result: result(429, { error: "too_many_attempts" }), write: write({ ...rec, attempts, hash: null }) };
        }
        return { result: result(400, { error: "incorrect", attemptsLeft: left }), write: write({ ...rec, attempts }) };
      }

      // Single use: burn the code immediately. A successful sign-in proves the
      // mailbox owner, so the per-email send history is reset: sign-out followed by
      // a new sign-in is not slowed by codes from the finished sign-in. (Unverified
      // requests stay capped per email and per IP.)
      // The session is only returned if this write commits.
      const { token, payload } = issueSession(email, rec.company, t);
      return {
        result: result(
          200,
          { ok: true, email, company: payload.co, expiresAt: payload.exp },
          { setSession: { token, maxAgeSec: (payload.exp - t) / 1000 } }
        ),
        write: write({ ...rec, hash: null, expiresAt: 0, usedAt: t, sends: [] }),
      };
    });
  }

  /* ---------- GET /api/session ---------- */
  async function getSession(token) {
    const t = now();
    const p = verifySession(token, cfg.sessionSecret, t);
    if (!p) return result(401, { authenticated: false }, token ? { clearSession: true } : {});

    let { co: company } = p;
    let refreshed = null;

    // Periodic re-check against the access sheet so removed partners lose access.
    if (t - p.chk >= cfg.accessRecheckMs) {
      try {
        const access = await checkAccess(p.sub);
        if (!access.allowed) return result(401, { authenticated: false, reason: "access_revoked" }, { clearSession: true });
        company = access.company || "";
        refreshed = issueSession(p.sub, company, t, p.exp); // same expiry, new check time
      } catch (err) {
        // Same policy as the existing app: if the sheet is unreachable, keep the session and retry later.
        log.warn("[session] access re-check deferred:", err.message);
      }
    }

    return result(
      200,
      { authenticated: true, email: p.sub, company, expiresAt: p.exp },
      refreshed ? { setSession: { token: refreshed.token, maxAgeSec: (p.exp - t) / 1000 } } : {}
    );
  }

  return { sendOtp, verifyOtp, getSession };
}
