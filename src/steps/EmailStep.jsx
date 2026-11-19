import { useEffect, useRef, useState } from "react";
import { sendOtp } from "../api.js";
import { errorMessage } from "../messages.jsx";

// Same rule as the original page and the server.
const EMAIL_RE = /^[^\s@'"\\]+@[^\s@'"\\]+\.[a-z]{2,}$/i;

export default function EmailStep({ initialEmail, notice, onSent }) {
  const [email, setEmail] = useState(initialEmail);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const input = useRef(null);

  useEffect(() => { input.current?.focus(); }, []);

  async function submit(e) {
    e.preventDefault();
    const value = email.trim().toLowerCase();
    setError(null);
    if (!EMAIL_RE.test(value)) {
      setError("Please enter a valid email address.");
      input.current?.focus();
      return;
    }
    setBusy(true);
    const r = await sendOtp(value, "start"); // fresh sign-in: replaces any earlier code
    setBusy(false);
    if (r.ok) onSent(value, r.data);
    else setError(errorMessage(r.data, value));
  }

  return (
    <form onSubmit={submit} noValidate>
      <h1>Sign in to the partner library</h1>
      <p>Enter the email address registered with your Lumber partner account. We'll email you a 6-digit code.</p>
      {notice && <div className="form-note">{notice}</div>}
      <label htmlFor="email">Work email</label>
      <input
        id="email" ref={input} type="email" autoComplete="email" inputMode="email"
        placeholder="you@company.com" value={email} maxLength={254}
        onChange={e => setEmail(e.target.value)} disabled={busy}
        aria-invalid={Boolean(error)} aria-describedby={error ? "email-err" : undefined}
      />
      <button className="cta-btn" type="submit" disabled={busy}>
        {busy ? <><span className="spinner light" aria-hidden="true" /> Checking…</> : "Continue"}
      </button>
      {error && <div className="form-error" id="email-err" role="alert">{error}</div>}
    </form>
  );
}
