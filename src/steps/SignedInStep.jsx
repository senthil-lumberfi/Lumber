import { useState } from "react";

export default function SignedInStep({ session, appPath, onSignOut }) {
  const [busy, setBusy] = useState(false);
  return (
    <div>
      <h1>You're already signed in</h1>
      <p>Signed in as <strong className="break">{session?.email}</strong>{session?.company ? <> · {session.company}</> : null}.</p>
      <a className="cta-btn" href={appPath}>Continue to Partner Hub</a>
      <div className="otp-links">
        <button type="button" className="link-btn muted" disabled={busy} onClick={async () => { setBusy(true); await onSignOut(); setBusy(false); }}>
          {busy ? "Signing out…" : "Sign out and use a different email"}
        </button>
      </div>
    </div>
  );
}
