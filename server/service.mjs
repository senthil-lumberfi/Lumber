/* OTP + session business logic. Pure: no HTTP, no globals. Every dependency is
   injected, so tests can use a fake clock, fake access list and captured email. */
import { generateOtp, hashOtp, newId, safeEqual, storeKey } from "./crypto.mjs";
import { signSession, verifySession } from "./session.mjs";
import { EMAIL_RE } from "./access.mjs";

const HOUR = 3600 * 1000;

const result = (status, body, extra = {}) => ({ status, body, ...extra });

export function createService({ cfg, store, sendEmail, checkAccess, now = Date.now, log = console }) {
  // Per-key mutex: serialises read-modify-write on one email/IP so parallel
  // requests can't double-spend attempts or bypass the cooldown.
  const locks = new Map();
  async function withLock(key, fn) {
    const prev = locks.get(key) || Promise.resolve();
    let release;
    const mine = new Promise(r => (release = r));
    const chain = prev.then(() => mine);
    locks.set(key, chain);
    await prev;
    try { return await fn(); } finally {
      release();
      if (locks.get(key) === chain) locks.delete(key);
    }
  }

  const normEmail = e => String(e || "").trim().toLowerCase();
  const otpKey = email => storeKey(cfg.otpSecret, "otp", email);
  const ipKey = ip => storeKey(cfg.otpSecret, "ip", ip || "unknown");

  function issueSession(email, company, t, exp) {
    const payload = { v: 1, sub: email, co: company || "", iat: t, exp: exp ?? t + cfg.sessionTtlMs, chk: t };
    return { token: signSession(payload, cfg.sessionSecret), payload };
  }

  /* ---------- POST /api/send-otp ---------- */
  async function sendOtp({ email, ip }) {
    email = normEmail(email);
    if (!EMAIL_RE.test(email) || email.length > 254) {
      return result(400, { error: "invalid_email" });
    }

    // Per-IP ceiling across all emails (anti-spam), counted before the sheet lookup.
    const ipLimited = await withLock("ip:" + ip, async () => {
      const t = now();
      const k = ipKey(ip);
      const rec = (await store.get(k)) || { sends: [] };
      rec.sends = rec.sends.filter(s => t - s < HOUR);
      if (rec.sends.length >= cfg.maxSendsPerIpPerHour) {
        return Math.ceil((rec.sends[0] + HOUR - t) / 1000);
      }
      rec.sends.push(t);
      await store.set(k, rec, HOUR);
      return 0;
    });
    if (ipLimited) return result(429, { error: "rate_limited", retryAfter: ipLimited });

    let access;
    try {
      access = await checkAccess(email);
    } catch (err) {
      log.warn("[send-otp] access check failed:", err.message);
      return result(503, { error: "access_check_unavailable" });
    }
    if (!access.allowed) return result(403, { error: "not_registered" });

    return withLock("otp:" + email, async () => {
      const t = now();
      const key = otpKey(email);
      const rec = await store.get(key);
      const sends = (rec?.sends || []).filter(s => t - s < HOUR);

      const lastSend = sends.length ? sends[sends.length - 1] : 0;
      if (lastSend && t - lastSend < cfg.resendCooldownMs) {
        return result(429, { error: "cooldown", retryAfter: Math.ceil((lastSend + cfg.resendCooldownMs - t) / 1000) });
      }
      if (sends.length >= cfg.maxSendsPerHour) {
        return result(429, { error: "hourly_limit", retryAfter: Math.ceil((sends[0] + HOUR - t) / 1000) });
      }

      const otp = generateOtp();
      const challengeId = newId();
      const next = {
        challengeId,
        hash: hashOtp(cfg.otpSecret, email, challengeId, otp), // only the HMAC is stored
        expiresAt: t + cfg.otpTtlMs,
        attempts: 0,
        company: access.company || "",
        sends: [...sends, t], // a send attempt counts toward the limits even if delivery fails
      };
      // Store first, then send: a new code always invalidates the previous one.
      await store.set(key, next, HOUR);

      try {
        await sendEmail(email, otp);
      } catch (err) {
        // err.message is safe to log (no key, no code); the browser only gets a generic code.
        const misconfigured = err.kind === "config";
        (misconfigured ? log.error : log.warn)(`[send-otp] email delivery failed${misconfigured ? " (CONFIGURATION)" : ""}:`, err.message);
        await store.set(key, { ...next, hash: null, expiresAt: 0 }, HOUR);
        return result(502, { error: misconfigured ? "email_not_configured" : "email_failed" });
      }

      return result(200, {
        ok: true,
        expiresIn: Math.round(cfg.otpTtlMs / 1000),
        resendIn: Math.round(cfg.resendCooldownMs / 1000),
        sendsLeft: cfg.maxSendsPerHour - next.sends.length,
      });
    });
  }

  /* ---------- POST /api/verify-otp ---------- */
  async function verifyOtp({ email, otp }) {
    email = normEmail(email);
    otp = String(otp ?? "").trim();
    if (!EMAIL_RE.test(email) || !/^\d{6}$/.test(otp)) return result(400, { error: "invalid_input" });

    return withLock("otp:" + email, async () => {
      const t = now();
      const key = otpKey(email);
      const rec = await store.get(key);
      if (!rec || !rec.hash) return result(400, { error: "no_active_code" });

      if (t >= rec.expiresAt) {
        await store.set(key, { ...rec, hash: null }, HOUR);
        return result(400, { error: "expired" });
      }
      if (rec.attempts >= cfg.maxAttempts) {
        await store.set(key, { ...rec, hash: null }, HOUR);
        return result(429, { error: "too_many_attempts" });
      }

      const ok = safeEqual(hashOtp(cfg.otpSecret, email, rec.challengeId, otp), rec.hash);
      if (!ok) {
        const attempts = rec.attempts + 1;
        const left = cfg.maxAttempts - attempts;
        if (left <= 0) {
          await store.set(key, { ...rec, attempts, hash: null }, HOUR);
          return result(429, { error: "too_many_attempts" });
        }
        await store.set(key, { ...rec, attempts }, HOUR);
        return result(400, { error: "incorrect", attemptsLeft: left });
      }

      // Single use: burn the code immediately. Send history is kept for the limits.
      await store.set(key, { ...rec, hash: null, expiresAt: 0, usedAt: t }, HOUR);

      const { token, payload } = issueSession(email, rec.company, t);
      return result(
        200,
        { ok: true, email, company: payload.co, expiresAt: payload.exp },
        { setSession: { token, maxAgeSec: (payload.exp - t) / 1000 } }
      );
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
