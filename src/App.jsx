import { useEffect, useState } from "react";
import { APP_PATH, getSession, logout } from "./api.js";
import EmailStep from "./steps/EmailStep.jsx";
import OtpStep from "./steps/OtpStep.jsx";
import SuccessStep from "./steps/SuccessStep.jsx";
import SignedInStep from "./steps/SignedInStep.jsx";
import { Snow, Drift, Lights, Holly, SeasonNote } from "./holiday.jsx";

// Holiday logo (Santa hat). Regular logo after the season:
// https://cdn.prod.website-files.com/64ba4b61a6e0ed8004b57d97/66f172583eca55ff6c30eb29_Lumber-Logo.webp
const LOGO = "/lumber-logo-holiday.webp";
const PENDING_KEY = "lphOtpPending"; // { email, expiresAt, resendAt } — no code, nothing secret

function loadPending() {
  try {
    const p = JSON.parse(sessionStorage.getItem(PENDING_KEY) || "null");
    return p && p.email && p.expiresAt > Date.now() ? p : null;
  } catch { return null; }
}
function savePending(p) {
  try { p ? sessionStorage.setItem(PENDING_KEY, JSON.stringify(p)) : sessionStorage.removeItem(PENDING_KEY); } catch { /* storage blocked */ }
}

function initialNotice() {
  const q = new URLSearchParams(window.location.search);
  if (q.has("ended")) return "Your access to the Partner Hub has ended or your session expired. Sign in again to continue.";
  if (q.has("signedout")) return "You've been signed out.";
  return "";
}

export default function App() {
  const [phase, setPhase] = useState("checking");
  const [pending, setPending] = useState(null);
  const [session, setSession] = useState(null);
  const [notice, setNotice] = useState(initialNotice);

  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, "", window.location.pathname);
    let alive = true;
    getSession().then(r => {
      if (!alive) return;
      if (r.ok && r.data.authenticated) { setSession(r.data); setPhase("signedIn"); return; }
      const p = loadPending();
      if (p) { setPending(p); setPhase("otp"); } else setPhase("email");
    });
    return () => { alive = false; };
  }, []);

  function onCodeSent(email, data) {
    const p = { email, expiresAt: Date.now() + data.expiresIn * 1000, resendAt: Date.now() + data.resendIn * 1000 };
    savePending(p);
    setPending(p);
    setNotice("");
    setPhase("otp");
  }

  function onVerified(data) {
    savePending(null);
    setSession(data);
    setPhase("success");
  }

  function backToEmail() {
    savePending(null);
    setPhase("email");
  }

  async function signOut() {
    savePending(null);
    await logout();
    setSession(null);
    setNotice("You've been signed out.");
    setPhase("email");
  }

  return (
    <div className="page xmas">
      <Snow />
      <Drift />
      <div className="announcement-bar">
        Happy holidays from the Lumber team &nbsp;|&nbsp; <a href="https://www.lumberfi.com" target="_blank" rel="noopener noreferrer">lumberfi.com</a>
      </div>
      <main className="gate-wrap">
        <Lights />
        <section className="gate-card" aria-live="polite">
          <Holly />
          <img className="logo" src={LOGO} alt="Lumber" height="44" />
          <div className="eyebrow">Partner Hub</div>

          {phase === "checking" && <div className="checking"><span className="spinner" aria-hidden="true" /> Checking your session…</div>}
          {phase === "email" && (
            <EmailStep initialEmail={pending?.email || ""} notice={notice} onSent={onCodeSent} />
          )}
          {phase === "otp" && pending && (
            <OtpStep pending={pending} onResent={onCodeSent} onVerified={onVerified} onBack={backToEmail} />
          )}
          {phase === "success" && <SuccessStep session={session} appPath={APP_PATH} />}
          {phase === "signedIn" && <SignedInStep session={session} appPath={APP_PATH} onSignOut={signOut} />}

          <SeasonNote />
          <div className="gate-foot">Need access? Contact your Lumber partner manager.</div>
        </section>
      </main>
    </div>
  );
}
