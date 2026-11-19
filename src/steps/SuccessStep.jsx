export default function SuccessStep({ session, appPath }) {
  return (
    <div className="success">
      <div className="success-icon" aria-hidden="true">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
      </div>
      <h1>You're verified</h1>
      <p>Signed in as <strong className="break">{session?.email}</strong>{session?.company ? <> · {session.company}</> : null}.</p>
      <a className="cta-btn" href={appPath}>Continue to Partner Hub</a>
    </div>
  );
}
