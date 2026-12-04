/* Runtime configuration, read from environment variables only. */

const posNum = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

function parseDevAllowlist(raw) {
  const map = new Map();
  for (const item of String(raw || "").split(",")) {
    const [email, ...rest] = item.split(":");
    const e = (email || "").trim().toLowerCase();
    if (e) map.set(e, rest.join(":").trim());
  }
  return map;
}

export function loadConfig(env = process.env, { dev = false } = {}) {
  return {
    // Security policy from the spec. Intentionally not configurable.
    otpTtlMs: 60 * 1000,          // a code is valid for exactly 60 s after it is issued
    resendCooldownMs: 60 * 1000,  // wait between sends while a code is outstanding
    // Emails per address per hour, counting codes that expired unused (each is a
    // real email). Reset by a successful sign-in. 10, not 5: codes now live 60 s.
    maxSendsPerHour: 10,
    maxAttempts: 5,
    maxSendsPerIpPerHour: 30,

    sessionTtlMs: posNum(env.SESSION_TTL_HOURS, 24) * 3600 * 1000,
    accessRecheckMs: posNum(env.ACCESS_RECHECK_MINUTES, 30) * 60 * 1000,

    otpSecret: env.OTP_SECRET || "",
    sessionSecret: env.SESSION_SECRET || "",
    accessSheetId: env.ACCESS_SHEET_ID || "",
    // Contact address shown only in "not registered" / "email not configured"
    // errors. Server-side so it never ships in the public JS bundle.
    contactEmail: String(env.CONTACT_EMAIL || "").trim(),

    emailProvider: String(env.EMAIL_PROVIDER || "mock").trim().toLowerCase(),
    fromEmail: env.OTP_FROM_EMAIL || "",
    resendApiKey: env.RESEND_API_KEY || "",
    postmarkToken: env.POSTMARK_SERVER_TOKEN || "",

    // SMTP (e.g. Zoho Mail). Port 465 = implicit TLS; 587 = STARTTLS (TLS required).
    smtpHost: String(env.SMTP_HOST || "").trim(),
    smtpPort: posNum(env.SMTP_PORT, 465),
    smtpUser: String(env.SMTP_USER || "").trim(),
    smtpPass: env.SMTP_PASS || "",

    dev,
    devAllowed: dev ? parseDevAllowlist(env.DEV_ALLOWED_EMAILS) : new Map(),
    port: posNum(env.PORT, 8787),
  };
}

/* "Name <a@b.co>" or "a@b.co" -> "a@b.co" (lower-case), else "". */
export function senderAddress(from) {
  const s = String(from || "").trim();
  const m = s.match(/<([^<>\s]+)>\s*$/);
  const addr = (m ? m[1] : s).toLowerCase();
  return /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(addr) ? addr : "";
}

/* Problem names only, never values, so misconfiguration fails closed without leaking secrets. */
export function configProblems(cfg) {
  const p = [];
  if (cfg.otpSecret.length < 32) p.push("OTP_SECRET missing or shorter than 32 chars (run: npm run setup)");
  if (cfg.sessionSecret.length < 32) p.push("SESSION_SECRET missing or shorter than 32 chars (run: npm run setup)");
  if (cfg.otpSecret && cfg.otpSecret === cfg.sessionSecret) p.push("OTP_SECRET and SESSION_SECRET must be different");
  if (!/^[A-Za-z0-9_-]{20,}$/.test(cfg.accessSheetId)) p.push("ACCESS_SHEET_ID missing or invalid");
  const fromAddr = senderAddress(cfg.fromEmail);
  if (!fromAddr) p.push('OTP_FROM_EMAIL missing or invalid (use "Name <address@domain>" or address@domain)');
  if (cfg.emailProvider === "resend") {
    if (!cfg.resendApiKey) p.push("RESEND_API_KEY missing (EMAIL_PROVIDER=resend)");
    else if (!/^re_[A-Za-z0-9_]{8,}$/.test(cfg.resendApiKey)) p.push('RESEND_API_KEY does not look like a Resend key (expected "re_…")');
    if (fromAddr && /@(example\.(com|org|net)|localhost)$/i.test(fromAddr)) {
      p.push("OTP_FROM_EMAIL still uses the placeholder domain — set a sender on a domain verified in Resend (or onboarding@resend.dev for a self-test)");
    }
  } else if (cfg.emailProvider === "postmark") {
    if (!cfg.postmarkToken) p.push("POSTMARK_SERVER_TOKEN missing (EMAIL_PROVIDER=postmark)");
  } else if (cfg.emailProvider === "mock") {
    if (!cfg.dev) p.push("EMAIL_PROVIDER=mock is only allowed with `npm run dev`");
  } else if (cfg.emailProvider === "smtp") {
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(cfg.smtpHost)) p.push("SMTP_HOST missing or invalid (EMAIL_PROVIDER=smtp)");
    if (![465, 587].includes(cfg.smtpPort)) p.push("SMTP_PORT must be 465 (SSL) or 587 (STARTTLS)");
    if (!senderAddress(cfg.smtpUser)) p.push("SMTP_USER missing or not an email address (EMAIL_PROVIDER=smtp)");
    if (!cfg.smtpPass) p.push("SMTP_PASS missing (EMAIL_PROVIDER=smtp): paste the app-specific password into .env");
  } else if (cfg.emailProvider === "inbox") {
    if (!cfg.dev) p.push("EMAIL_PROVIDER=inbox is only allowed with `npm run dev`");
  } else {
    p.push("EMAIL_PROVIDER must be mock, inbox, resend, postmark or smtp");
  }
  return p;
}
