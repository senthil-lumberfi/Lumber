import { useEffect, useRef, useState } from "react";
import { sendOtp, verifyOtp } from "../api.js";
import { CODE_DEAD, errorMessage } from "../messages.jsx";
import { useCountdown } from "../useCountdown.js";

export default function OtpStep({ pending, onResent, onVerified, onBack }) {
  const { email, expiresAt, resendAt } = pending; // expiresAt: only used to refocus on a new code
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState(null);
  const [dead, setDead] = useState(false);
  const [info, setInfo] = useState("");
  const input = useRef(null);
  const lastTried = useRef("");
  // Server-reported cooldown (from a 429 "cooldown" reply), so the one visible
  // timer always matches what the server will accept.
  const [serverResendAt, setServerResendAt] = useState(0);

  // Expiry is decided only by the server when Verify is submitted: no local
  // expiry timer, so the input never locks and no "expired" alert appears on
  // its own. The server rejects expired codes regardless.
  const resendIn = useCountdown(Math.max(resendAt, serverResendAt));

  useEffect(() => { input.current?.focus(); }, [expiresAt]);

  async function verify(value) {
    if (busy) return;
    if (!/^\d{6}$/.test(value)) { setError("Enter the 6-digit code from your email."); return; }
    lastTried.current = value;
    setBusy(true);
    setError(null);
    setInfo("");
    const r = await verifyOtp(email, value);
    setBusy(false);
    if (r.ok) { onVerified(r.data); return; }
    setError(errorMessage(r.data, email));
    if (CODE_DEAD.has(r.data.error)) setDead(true);
    setCode("");
    input.current?.focus();
  }

  function onChange(e) {
    const digits = e.target.value.replace(/\D/g, "").slice(0, 6);
    setCode(digits);
    if (error) setError(null);
    // Auto-submit once 6 digits are typed or pasted (not again for the same rejected value).
    if (digits.length === 6 && digits !== lastTried.current) verify(digits);
  }

  async function resend() {
    if (resendIn > 0 || resending) return;
    setResending(true);
    // Clear the stale verification state together: clearing only `error` would
    // reveal the "can no longer be used" box (dead && !error) during the request.
    setError(null);
    setDead(false);
    setInfo("");
    const r = await sendOtp(email);
    setResending(false);
    if (r.ok) {
      setCode("");
      lastTried.current = "";
      setServerResendAt(0);
      setInfo("A new code is on its way. Earlier codes no longer work.");
      onResent(email, r.data); // resets the countdown from the server's resendIn
    } else {
      setError(errorMessage(r.data, email));
      if (r.data.error === "cooldown" && r.data.retryAfter > 0) setServerResendAt(Date.now() + r.data.retryAfter * 1000);
    }
  }

  return (
    <form onSubmit={e => { e.preventDefault(); verify(code); }} noValidate>
      <h1>Check your email</h1>
      <p>We sent a 6-digit code to <strong className="break">{email}</strong>.</p>

      {dead && !error && (
        <div className="otp-status bad" role="status">This code can no longer be used.</div>
      )}

      <label htmlFor="otp">Verification code</label>
      <input
        id="otp" ref={input} className="otp-input" type="text" inputMode="numeric"
        autoComplete="one-time-code" pattern="\d{6}" maxLength={6} placeholder="000000"
        value={code} onChange={onChange} disabled={busy}
        aria-invalid={Boolean(error)} aria-describedby={error ? "otp-err" : undefined}
      />
      <button className="cta-btn" type="submit" disabled={busy || code.length !== 6}>
        {busy ? <><span className="spinner light" aria-hidden="true" /> Verifying…</> : "Verify"}
      </button>

      {error && <div className="form-error" id="otp-err" role="alert">{error}</div>}
      {info && !error && <div className="form-note after">{info}</div>}

      <div className="otp-links">
        <button type="button" className="link-btn" onClick={resend} disabled={resendIn > 0 || resending}>
          {resending ? "Sending…" : resendIn > 0 ? `Resend code in ${resendIn}s` : "Resend code"}
        </button>
        <button type="button" className="link-btn muted" onClick={onBack} disabled={busy || resending}>
          ← Use a different email
        </button>
      </div>
    </form>
  );
}
