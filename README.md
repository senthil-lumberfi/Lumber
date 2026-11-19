# Partner Hub Auth

Email one-time-code sign-in for the Lumber Partner Hub. The **sign-in screen is React**. The **Partner Hub library is the original HTML page, unchanged except for its sign-in boot code**, and is only served after the server has verified the session.

Runs two ways, from the same code in `server/`:

- **Locally** with `npm run dev` / `npm start` (Node server, in-memory store).
- **On Vercel** as serverless functions in `api/` plus static files from `dist/`, with OTP and rate-limit state in Upstash Redis (`api/_store-kv.js`). Build and routes are in `vercel.json`.

## How it works

```
Browser                          Local Node server (127.0.0.1 / ::1 :8787)
/  (React)  ── email ──────────► POST /api/send-otp
                                   ├─ check email against the access sheet (read-only)
                                   ├─ limits: 60 s cooldown, 5 sends/hour/email, 30/hour/IP
                                   ├─ make a 6-digit code (crypto.randomInt), store HMAC only
                                   └─ email it (Resend / Postmark / mock)
            ── code ───────────► POST /api/verify-otp
                                   ├─ 5-minute expiry, max 5 wrong tries, single use
                                   └─ sets HttpOnly cookie lph_session (signed, 24 h)
/app/ ──────────────────────────► server checks cookie → serves app/index.html, else 302 → /
  page boot ──────────────────► GET /api/session → { email, company }  → enterApp()
  Sign out ───────────────────► POST /api/logout → back to /
```

Session re-check: every 30 minutes the server re-checks the access sheet. Removed partners are signed out. If the sheet can't be reached, the session is kept (the same policy as the original page).

## Folder layout

| Path | Purpose |
|---|---|
| `src/` | React sign-in UI (email → code → success) |
| `server/` | API logic shared by both runtimes. Local entry point: `index.mjs` (+ `app.mjs`, `store.mjs`) |
| `api/` | Vercel functions (`/api/*`, `/app` via rewrite) and the Upstash Redis store |
| `vercel.json` | Vercel build, functions, rewrites and headers (no secrets) |
| `app/index.html` | Copy of `index_18 (1).html` with a small, marked `[OTP integration]` patch |
| `reference/index_18 (1).original.html` | Unmodified baseline copy, kept for comparison |
| `tests/` | Automated tests (no network, no email) |
| `.env.example` | Variable names (copy with `npm run setup`) |

What changed in `app/index.html` compared with the original: only the `Boot` block. Instead of reading `localStorage`, it asks `/api/session`, wraps `signOut()` to also call `/api/logout`, and checks the session every 5 minutes. Library rendering, Google Sheets loading, search, filters, sync and the live label are byte-for-byte unchanged. To compare, run `git diff --no-index "reference/index_18 (1).original.html" app/index.html`.

## Run locally (PowerShell)

```powershell
cd C:\Users\Admin\Lumber\partner-hub-auth
npm install        # first time only
npm run setup      # first time only: creates .env with random secrets
npm run dev
```

Open **http://localhost:8787/**

Stop with `Ctrl+C`. Run the tests with `npm test`.

### Testing without real email (default: `EMAIL_PROVIDER=mock`)

- No email is sent. The code appears in the terminal running `npm run dev`, and in `.dev-outbox\latest.json`.
- `DEV_ALLOWED_EMAILS` in `.env` adds test addresses that count as "registered", only in `npm run dev`. `.env` currently includes `qa-tester@example.com:QA Test Co`.
- A real partner email from the access sheet also works. The sheet is read live.

### Local test inbox (`EMAIL_PROVIDER=inbox`)

Use this to test with several different addresses before a sending domain is verified.

- No email is sent. Each OTP email is kept in server memory and shown at **http://localhost:8787/dev-inbox**. The page refreshes every 5 seconds.
- Codes are not printed in the terminal or written to disk. Messages are cleared after 1 hour or when the server restarts.
- The access sheet check is unchanged. Only allowed addresses (exact rows, or `@domain` rows such as `@cyces.co`) get a code. Unlisted addresses are still refused.
- Works only with `npm run dev`. The server refuses to start with `inbox` otherwise, and `/dev-inbox` does not exist with any other provider.

## Sending real email from an existing mailbox (SMTP, e.g. Zoho Mail)

`EMAIL_PROVIDER=smtp` sends each OTP from a normal mailbox through its provider's SMTP server. No sending domain needs to be added anywhere; the mailbox's own domain records are used.

1. In the mailbox provider, create an **app-specific password**. For Zoho: accounts.zoho.com → Security → App Passwords. Two-factor sign-in may need to be on first. The organisation admin must allow SMTP access.
2. Edit `.env`:
   ```
   EMAIL_PROVIDER=smtp
   SMTP_HOST=smtppro.zoho.com
   SMTP_PORT=465
   SMTP_USER=you@yourdomain.com
   SMTP_PASS=<app-specific password>
   OTP_FROM_EMAIL="Lumber Partner Hub <you@yourdomain.com>"
   ```
   `OTP_FROM_EMAIL` must be `SMTP_USER` or an alias verified in that mailbox.
3. Run `npm run smtp:check`. It connects and logs in only; **no email is sent**.
4. Restart `npm run dev`. The startup output shows `SMTP login check: OK` or the exact server response.

Errors: a rejected login (`535`) or refused sender (`553`/`550`) is logged as `email delivery failed (CONFIGURATION): SMTP …`, and the user sees "Sign-in emails can't be sent right now". Network problems are logged as warnings, and the user sees "try again". There is no fallback to mock or inbox. The password is never logged.

## Sending real email (Resend)

1. Pick a provider. **Resend** is recommended (Postmark is also supported).
2. Create an API key. In Resend: *API Keys → Create*, permission *Sending access*.
3. Verify the sending domain. Add the SPF/DKIM DNS records the provider shows you on the domain used in `OTP_FROM_EMAIL` (for example a subdomain of lumberfi.com). This needs someone with DNS access.
   - For a quick test before verifying the domain, Resend allows `OTP_FROM_EMAIL=onboarding@resend.dev`, but it only delivers to the email address of your Resend account.
4. Edit `.env`:
   ```
   EMAIL_PROVIDER=resend
   RESEND_API_KEY=<your key>
   OTP_FROM_EMAIL="Lumber Partner Hub <no-reply@your-verified-domain>"
   ```
5. Restart `npm run dev`.

In `resend` mode codes are **never** printed, and there is no fallback to mock. If the key or sender is missing or malformed, the server refuses to start and lists the problem. If Resend rejects a send:

- **401 / 403 / 422** (bad key or unverified sender): the server logs `email delivery failed (CONFIGURATION): Resend 403 …`, and the user sees "Sign-in emails can't be sent right now".
- **429 / 5xx / network**: the server logs a warning, and the user sees "couldn't send the email, try again".

The API key is read only by the server. It is never sent to the browser (Vite exposes only `VITE_*` variables).

## Security properties

- The 6-digit code is made with `crypto.randomInt`. Only `HMAC-SHA256(OTP_SECRET, challenge|email|code)` is stored. Codes are never logged, except by the local-only mock provider, which refuses to run outside `npm run dev`.
- 5-minute expiry. 60 s resend cooldown. 5 sends per hour per email. 30 per hour per IP. 5 wrong tries, then the code is burned. Single use. Every new code cancels the previous one.
- Codes are compared in constant time, and a per-email lock stops parallel guessing.
- Sessions are HMAC-signed tokens in an `HttpOnly; SameSite=Lax` cookie (`Secure` when served over HTTPS). They are never readable by JavaScript.
- POSTs must be JSON, same-origin and at most 4 KB. API responses are `no-store`.
- `.env`, `server/`, `.dev-outbox/`, `reference/` and other project files are never served.

## Known limits

- Locally, OTP and rate-limit state is held in memory. Restarting the local server cancels pending codes (fails safe). On Vercel it is in Upstash Redis.
- The library page still loads collateral directly from the public Google Sheets, exactly as before. The sheets themselves remain readable by anyone with their IDs; that is unchanged and outside this module.
