/* Server error codes -> user-facing messages (wording follows the original page). */
/* The contact address is never bundled: the server adds it (`contact`) only to
   the error responses that need it. Without one, fall back to generic wording. */
const EMAIL_OK = /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i;

export function ContactLink({ email }) {
  if (!email || !EMAIL_OK.test(email)) return <>your Lumber contact</>;
  const href = `mailto:${email}?subject=${encodeURIComponent("Partner Hub access request")}`;
  return <a href={href}>{email}</a>;
}

const wait = s => (s >= 120 ? `${Math.ceil(s / 60)} minutes` : `${s} seconds`);

export function errorMessage(data, email) {
  switch (data?.error) {
    case "invalid_email":
      return "Please enter a valid email address.";
    case "not_registered":
      return (
        <>We couldn't find <b>{email}</b> on our partner list. To request access, contact <ContactLink email={data.contact} />.</>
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
      return <>Sign-in emails can't be sent right now. Please contact <ContactLink email={data.contact} />.</>;
    case "incorrect":
      return `That code isn't right. ${data.attemptsLeft} attempt${data.attemptsLeft === 1 ? "" : "s"} left.`;
    case "expired":
      return "OTP expired. Please resend OTP.";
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
