/* OTP email delivery: Resend (default), Postmark, or a local-only mock. */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import nodemailer from "nodemailer";

const SUBJECT = "Your Lumber Partner Hub verification code";

// Served from public/ -> dist/ root. Light = dark wordmark for light backgrounds;
// dark = white wordmark for dark backgrounds.
const LOGO_PATHS = { light: "/lumber-logo-mint-black.png", dark: "/lumber-logo-white-text.png" };

/* Public HTTPS origin of the deployed app, or "" when unknown.
   Priority:
   1. SITE_URL (explicit; scheme optional, e.g. "partners.lumberfi.com").
   2. VERCEL_PROJECT_PRODUCTION_URL: auto-injected by Vercel, the project's
      production domain (custom domain if set, else <project>.vercel.app).
   VERCEL_URL is deliberately NOT used: it is the per-deployment URL
   (<project>-<hash>-<team>.vercel.app), which Vercel Deployment Protection
   answers with 401 for anonymous requests, so Gmail/Outlook image proxies
   cannot load the logo from it.
   Read at send time (not module load) so tests and runtimes see current env. */
export function siteOrigin(env = process.env) {
  for (const raw of [env.SITE_URL, env.VERCEL_PROJECT_PRODUCTION_URL]) {
    const v = String(raw || "").trim();
    if (!v) continue;
    try {
      const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`);
      if (u.protocol === "https:" && u.hostname.includes(".")) return u.origin;
    } catch { /* invalid value: try the next source */ }
  }
  return "";
}

/* Absolute HTTPS logo URL for "light" (default) or "dark" backgrounds;
   "" suppresses the <img> instead of a broken image. */
export function logoUrl(env = process.env, theme = "light") {
  const origin = siteOrigin(env);
  return origin ? `${origin}${LOGO_PATHS[theme] || LOGO_PATHS.light}` : "";
}

/* Dark-mode styles. Clients that ignore them (Gmail, Outlook for Windows) keep
   the inline light design with the mint-black logo, which is always readable on
   the white card. Clients that apply them (Apple Mail, iOS Mail, Outlook.com /
   Outlook apps) get a dark card and the white-text logo.
   Outlook dark mode marks elements whose BACKGROUND it darkened with data-ogsb
   and elements whose TEXT colour it changed with data-ogsc. The logo's ancestors
   (td, table.lm-card) set a background but no text colour, so only data-ogsb is
   ever present above the logo; [data-ogsc] alone never matched. */
const DARK_STYLE = `<style>
:root{color-scheme:light dark;supported-color-schemes:light dark}
@media (prefers-color-scheme:dark){
.lm-bg{background:#0C111D!important}
.lm-card{background:#161B26!important;border-color:#333741!important}
.lm-h1{color:#F5F5F6!important}
.lm-p{color:#CECFD2!important}
.lm-code{background:#1F242F!important;color:#7AECB4!important}
.lm-muted{color:#94969C!important}
.lm-logo-light{display:none!important}
.lm-logo-dark{display:block!important;max-height:none!important;overflow:visible!important}
}
[data-ogsb] .lm-logo-light,[data-ogsc] .lm-logo-light{display:none!important}
[data-ogsb] .lm-logo-dark,[data-ogsc] .lm-logo-dark{display:block!important;max-height:none!important;overflow:visible!important}
</style>`;

/* Light logo is the inline default. The dark logo is hidden inline (and removed
   entirely for Outlook for Windows via the !mso conditional) so clients without
   <style> support never show both. Both occupy the same 36px-high slot with the
   same 24px bottom margin; the white-text PNG (294x98) is narrower than the
   mint-black PNG (420x108), so it is 108px wide to keep its aspect ratio. */
function logoHtml(env = process.env) {
  const light = logoUrl(env, "light");
  if (!light) return "";
  const dark = logoUrl(env, "dark");
  return `<img class="lm-logo-light" src="${light}" alt="Lumber" width="140" height="36" style="display:block;margin-bottom:24px">
<!--[if !mso]><!--><div class="lm-logo-dark" style="display:none;max-height:0;overflow:hidden;mso-hide:all"><img src="${dark}" alt="Lumber" width="108" height="36" style="display:block;margin-bottom:24px;border:0"></div><!--<![endif]-->`;
}

/* "60 seconds", "5 minutes": how long a code is valid, for the email text. */
export function expiryLabel(ttlMs) {
  return ttlMs < 120_000 ? `${Math.round(ttlMs / 1000)} seconds` : `${Math.round(ttlMs / 60000)} minutes`;
}

export function renderOtpEmail(otp, expiry) {
  const logo = logoHtml();
  const text =
    `Your Lumber Partner Hub verification code is ${otp}\n\n` +
    `It expires in ${expiry}. If you didn't request it, you can ignore this email.\n` +
    `Lumber will never ask you for this code.`;
  const html = `<!doctype html><html><head><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">${DARK_STYLE}</head><body class="lm-bg" style="margin:0;background:#F9FAFB;font-family:Inter,-apple-system,Segoe UI,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td class="lm-bg" align="center" style="padding:32px 16px">
<table class="lm-card" role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#FFFFFF;border:1px solid #D0D5DD;border-radius:12px">
<tr><td style="padding:32px 28px">
${logo}
<h1 class="lm-h1" style="margin:0 0 8px;font-size:20px;color:#101828">Your verification code</h1>
<p class="lm-p" style="margin:0 0 20px;font-size:14px;line-height:1.5;color:#475467">Enter this code in the Lumber Partner Hub to sign in.</p>
<div class="lm-code" style="background:#F2F4F7;border-radius:8px;padding:18px;text-align:center;font-size:30px;font-weight:700;letter-spacing:8px;color:#003333;font-family:Menlo,Consolas,monospace">${otp}</div>
<p class="lm-muted" style="margin:20px 0 0;font-size:12px;line-height:1.5;color:#667085">Expires in ${expiry}. If you didn't request this code, you can ignore this email. Lumber will never ask you for it.</p>
</td></tr></table></td></tr></table></body></html>`;
  return { subject: SUBJECT, text, html };
}

/* Delivery failure. `kind` tells the service what to report to the browser:
   "config"    = our setup is wrong (bad key, unverified sender) -> admin must fix
   "temporary" = provider/network problem -> user can retry
   `detail` is for the server log only. It never contains the API key or the code. */
export class EmailError extends Error {
  constructor(kind, detail) {
    super(detail);
    this.name = "EmailError";
    this.kind = kind;
  }
}

const RESEND_URL = "https://api.resend.com/emails";

/* Resend's documented error statuses -> what went wrong, in plain words. */
function resendFailure(status, body) {
  const name = String(body?.name || "").slice(0, 60);
  const message = String(body?.message || "").replace(/re_[A-Za-z0-9_]+/g, "re_***").slice(0, 200);
  const info = `Resend ${status}${name ? " " + name : ""}${message ? ": " + message : ""}`;
  if (status === 401 || status === 403) {
    return new EmailError("config", `${info} — check RESEND_API_KEY and that the OTP_FROM_EMAIL domain is verified in Resend.`);
  }
  if (status === 422 || status === 400) {
    return new EmailError("config", `${info} — Resend rejected the message (often an invalid or unverified OTP_FROM_EMAIL).`);
  }
  if (status === 429) return new EmailError("temporary", `${info} — Resend rate limit or daily quota reached.`);
  return new EmailError("temporary", `${info} — Resend service error.`);
}

/* Startup diagnostic only (read-only, sends nothing): is the OTP_FROM_EMAIL domain
   verified in this Resend account? Returns { ok, message }. Never throws. */
export async function checkResendSender(cfg, fetchImpl = fetch) {
  const addr = senderDomain(cfg.fromEmail);
  if (addr === "resend.dev") {
    return { ok: false, message: "sender is onboarding@resend.dev: Resend only delivers to the Resend account owner's address" };
  }
  try {
    const res = await fetchImpl("https://api.resend.com/domains", {
      headers: { Authorization: `Bearer ${cfg.resendApiKey}` },
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 401 || res.status === 403) {
      let body = null;
      try { body = await res.json(); } catch { /* not JSON */ }
      const why = String(body?.message || "").replace(/re_[A-Za-z0-9_]+/g, "re_***").slice(0, 160);
      return { ok: null, message: `could not check sender domain (Resend ${res.status}${why ? ": " + why : ""}); the first send will show the result` };
    }
    if (!res.ok) return { ok: null, message: `could not check sender domain (Resend ${res.status})` };
    const list = (await res.json())?.data || [];
    const d = list.find(x => String(x.name).toLowerCase() === addr);
    if (!d) {
      const others = list.map(x => `${x.name} (${x.status})`).join(", ") || "none";
      return { ok: false, message: `domain "${addr}" is NOT in this Resend account (domains: ${others}). Every send will be rejected.` };
    }
    if (d.status !== "verified") {
      return { ok: false, message: `domain "${addr}" status is "${d.status}", not verified. Every send will be rejected until its DNS records verify.` };
    }
    return { ok: true, message: `domain "${addr}" is verified` };
  } catch (err) {
    return { ok: null, message: `could not reach Resend to check the sender domain (${err.name === "TimeoutError" ? "timeout" : "network error"})` };
  }
}

/* ---------- SMTP (e.g. Zoho Mail) ---------- */

/* Default timeouts, used by the local server and the Vercel functions. A caller
   can pass shorter ones (createEmailSender's smtpTimeouts option) so a slow mail
   server fails cleanly inside a tighter time limit. */
export const SMTP_TIMEOUTS = { connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000 };

export function createSmtpTransport(cfg, timeouts = SMTP_TIMEOUTS) {
  return nodemailer.createTransport({
    host: cfg.smtpHost,
    port: cfg.smtpPort,
    secure: cfg.smtpPort === 465, // 465 = implicit TLS
    requireTLS: true,             // 587: refuse to send credentials without STARTTLS
    auth: { user: cfg.smtpUser, pass: cfg.smtpPass },
    ...timeouts,
  });
}

const SMTP_CONFIG_CODES = new Set([530, 534, 535, 550, 551, 553, 554]);
const SMTP_CONFIG_ERRS = new Set(["EAUTH", "ENOAUTH", "EENVELOPE", "EMESSAGE", "ETLS"]);

/* nodemailer error -> EmailError. Detail is for the server log; never contains the password or the code. */
export function smtpFailure(err, cfg, otp) {
  const code = Number(err?.responseCode) || 0;
  let response = String(err?.response || err?.message || "").replace(/\s+/g, " ").slice(0, 220);
  if (cfg.smtpPass) response = response.split(cfg.smtpPass).join("***");
  if (otp) response = response.split(otp).join("******");
  const info = `SMTP ${code || err?.code || "error"}${response ? ": " + response : ""}`;
  if (SMTP_CONFIG_CODES.has(code) || SMTP_CONFIG_ERRS.has(err?.code)) {
    const hint = code === 535 || err?.code === "EAUTH"
      ? "login rejected: check SMTP_USER and the app-specific SMTP_PASS, and that SMTP access is enabled for the mailbox"
      : "the server refused the message: OTP_FROM_EMAIL must be SMTP_USER or an alias verified in the mailbox";
    return new EmailError("config", `${info} — ${hint}.`);
  }
  return new EmailError("temporary", `${info} — mail server or network problem.`);
}

/* Startup / manual check: connects and logs in only. Sends nothing. Never throws. */
export async function checkSmtpLogin(cfg, transport = createSmtpTransport(cfg)) {
  try {
    await transport.verify();
    const from = senderAddressOf(cfg.fromEmail);
    const note = from && from !== cfg.smtpUser.toLowerCase()
      ? ` Note: OTP_FROM_EMAIL (${from}) differs from SMTP_USER; it must be a verified alias or sends will be refused.`
      : "";
    return { ok: true, message: `connected to ${cfg.smtpHost}:${cfg.smtpPort} and logged in as ${cfg.smtpUser}.${note}` };
  } catch (err) {
    return { ok: false, message: smtpFailure(err, cfg).message };
  }
}

function senderAddressOf(from) {
  const s = String(from || "").trim();
  const m = s.match(/<([^<>\s]+)>\s*$/);
  return (m ? m[1] : s).toLowerCase();
}

function senderDomain(from) {
  const s = String(from || "").trim();
  const m = s.match(/<([^<>\s]+)>\s*$/);
  return (m ? m[1] : s).split("@")[1]?.toLowerCase() || "";
}

export function createEmailSender(cfg, { fetchImpl = fetch, outboxDir, mockSink, inbox, smtpTransport, smtpTimeouts } = {}) {
  const expiry = expiryLabel(cfg.otpTtlMs);
  let smtp = smtpTransport || null; // created on first use

  return async function sendOtpEmail(to, otp) {
    const msg = renderOtpEmail(otp, expiry);

    if (cfg.emailProvider === "resend") {
      // Never falls back to mock/terminal output: missing config is an error.
      if (!cfg.resendApiKey || !cfg.fromEmail) throw new EmailError("config", "Resend selected but RESEND_API_KEY or OTP_FROM_EMAIL is empty.");
      let res;
      try {
        res = await fetchImpl(RESEND_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${cfg.resendApiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            from: cfg.fromEmail,
            to: [to],
            subject: msg.subject,
            html: msg.html,
            text: msg.text,
            tags: [{ name: "category", value: "otp" }],
          }),
          signal: AbortSignal.timeout(15000),
        });
      } catch (err) {
        throw new EmailError("temporary", `Could not reach Resend (${err.name === "TimeoutError" ? "timeout" : "network error"}).`);
      }
      if (!res.ok) {
        let body = null;
        try { body = await res.json(); } catch { /* not JSON */ }
        throw resendFailure(res.status, body);
      }
      return;
    }

    if (cfg.emailProvider === "smtp") {
      // Never falls back to mock/inbox/terminal: missing config is an error.
      if (!cfg.smtpHost || !cfg.smtpUser || !cfg.smtpPass || !cfg.fromEmail) {
        throw new EmailError("config", "SMTP selected but SMTP_HOST, SMTP_USER, SMTP_PASS or OTP_FROM_EMAIL is empty.");
      }
      smtp ||= createSmtpTransport(cfg, smtpTimeouts);
      try {
        await smtp.sendMail({ from: cfg.fromEmail, to, subject: msg.subject, text: msg.text, html: msg.html });
      } catch (err) {
        throw smtpFailure(err, cfg, otp);
      }
      return;
    }

    if (cfg.emailProvider === "postmark") {
      const res = await fetchImpl("https://api.postmarkapp.com/email", {
        method: "POST",
        headers: { "X-Postmark-Server-Token": cfg.postmarkToken, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ From: cfg.fromEmail, To: to, Subject: msg.subject, HtmlBody: msg.html, TextBody: msg.text, MessageStream: "outbound" }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error(`postmark responded ${res.status}`);
      return;
    }

    if (cfg.emailProvider === "inbox") {
      // Local dev only: kept in memory and shown at /dev-inbox. Never sent, never printed.
      if (!cfg.dev) throw new EmailError("config", "Local test inbox is disabled outside `npm run dev`.");
      if (!inbox) throw new EmailError("config", "Local test inbox is not running.");
      inbox.add({ to, from: cfg.fromEmail, subject: msg.subject, text: msg.text });
      return;
    }

    if (cfg.emailProvider === "mock") {
      if (!cfg.dev) throw new EmailError("config", "Mock email provider is disabled outside `npm run dev`.");
      const record = { to, subject: msg.subject, code: otp, sentAt: new Date().toISOString() };
      if (mockSink) { mockSink(record); return; }
      // Local dev only: this is the one place a code is shown, because no real email is sent.
      const dir = outboxDir || path.resolve(".dev-outbox");
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "latest.json"), JSON.stringify(record, null, 2));
      console.log(`\n  [MOCK EMAIL — not sent] to ${to}  code: ${otp}  (expires in ${expiry})\n`);
      return;
    }

    throw new EmailError("config", "Unknown EMAIL_PROVIDER.");
  };
}
