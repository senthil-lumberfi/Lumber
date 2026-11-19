/* Thin client for the auth API. No secrets and no tokens live in the browser:
   the session is an HttpOnly cookie the page cannot read. */

async function call(path, body) {
  try {
    const res = await fetch(path, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
      cache: "no-store",
    });
    let data = {};
    try { data = await res.json(); } catch { /* non-JSON error page */ }
    if (!res.ok && !data.error && res.status !== 401) data.error = "server_error";
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: "network" } };
  }
}

/* intent "start" = fresh sign-in from the email screen; omitted = resend. */
export const sendOtp = (email, intent) => call("/api/send-otp", intent ? { email, intent } : { email });
export const verifyOtp = (email, otp) => call("/api/verify-otp", { email, otp });
export const getSession = () => call("/api/session");
export const logout = () => call("/api/logout", {});

export const APP_PATH = "/app/";
