/* Server error codes -> user-facing messages (wording follows the original page). */
export const CONTACT_EMAIL = import.meta.env.VITE_CONTACT_EMAIL || "sales@lumberfi.com";

export function ContactLink() {
  const href = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent("Partner Hub access request")}`;
  return <a href={href}>{CONTACT_EMAIL}</a>;
}

const wait = s => (s >= 120 ? `${Math.ceil(s / 60)} minutes` : `${s} seconds`);

export function errorMessage(data, email) {
  switch (data?.error) {
    case "invalid_email":
      return "Please enter a valid email address.";
    case "not_registered":
      return (
        <>We couldn't find <b>{email}</b> on our partner list. To request access, contact <ContactLink />.</>
      );
    case "access_check_unavailable":
      return "We couldn't verify your access right now. Please try again in a moment.";
    case "cooldown":
      return `Please wait ${wait(data.retryAfter || 60)} before requesting another code.`;
    case "hourly_limit":
    case "rate_limited":
      return `Too many codes requested. Please try again in ${wait(data.retryAfter || 3600)}.`;
    case "email_failed":
      return "We couldn't send the email. Please try again in a moment.";
    case "email_not_configured":
      return <>Sign-in emails can't be sent right now. Please contact <ContactLink />.</>;
    case "incorrect":
      return `That code isn't right. ${data.attemptsLeft} attempt${data.attemptsLeft === 1 ? "" : "s"} left.`;
    case "expired":
      return "This code has expired. Request a new one below.";
    case "too_many_attempts":
      return "Too many incorrect attempts. Request a new code below.";
    case "no_active_code":
      return "There's no active code for this email. Request a new one below.";
    case "invalid_input":
      return "Enter the 6-digit code from your email.";
    case "network":
      return "Network error. Check your connection and try again.";
    default:
      return "Something went wrong. Please try again.";
  }
}

/* Errors after which the current code can no longer be used. */
export const CODE_DEAD = new Set(["expired", "too_many_attempts", "no_active_code"]);
