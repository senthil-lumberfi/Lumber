import { useEffect } from "react";

export default function SuccessStep({ session, appPath }) {
  // Navigate immediately — no delay — so the sign-in page is never visible
  // again after the OTP is accepted. The browser shows this screen only during
  // the brief page-load transition to /app/.
  useEffect(() => {
    window.location.assign(appPath);
  }, [appPath]);

  return (
    <div className="success">
      <div className="success-icon" aria-hidden="true">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
      </div>
      <h1>You're verified</h1>
      <p>Signed in as <strong className="break">{session?.email}</strong>{session?.company ? <> · {session.company}</> : null}. Taking you to the partner library…</p>
      <a className="cta-btn" href={appPath}>Continue to Partner Hub</a>
    </div>
  );
}
