# Partner Hub Auth

Email one-time-code sign-in for the Lumber Partner Hub. The **sign-in screen is React**. The **Partner Hub library is the original HTML page, unchanged except for its sign-in boot code**, and is only served after the server has verified the session.

Runs two ways, from the same code in `server/`:

- **Locally** with `npm run dev` / `npm start` (Node server, in-memory store).
- **On Netlify** as one Netlify Function plus static files, with OTP and rate-limit state in Netlify Blobs. See [Deploying to Netlify](#deploying-to-netlify). Not deployed yet.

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
| `server/web.mjs`, `server/netlify-runtime.mjs`, `server/store-blobs.mjs` | Netlify: Request/Response routes, production wiring, Netlify Blobs store |
| `netlify/functions/auth.mjs` | The Netlify Function (`/api/*`, `/app/`) |
| `scripts/embed-legacy-app.mjs` | Netlify build step: bundles `app/index.html` into the function (output in git-ignored `netlify/generated/`) |
| `netlify.toml` | Netlify build settings and headers (no secrets) |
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

## Deploying to Netlify

Nothing has been deployed, and no Netlify site is linked. These are the steps for when you are ready.

### How it runs on Netlify

| Path | Served by |
|---|---|
| `/`, `/assets/*` | Static files from `dist/` (the React sign-in UI) |
| `/api/*`, `/app`, `/app/` | `netlify/functions/auth.mjs` (routes declared in its `config.path`) |

- `npm run build:netlify` embeds `app/index.html` into the function, then runs `vite build`. The Partner Hub page is therefore never a public static file; it is only returned after the session cookie is verified.
- OTP and rate-limit records are kept in the Netlify Blobs store `partner-hub-auth-otp` (site-wide, survives deploys). Keys are HMACs, so no raw email or IP address is stored, and the code itself is stored only as an HMAC.
- Every read uses strong consistency. Every write is conditional on the ETag that was read (`If-Match`, or `If-None-Match: *` for new records). A conflicting write is retried from a fresh read, so parallel requests on different function instances can't skip the cooldown or exceed the attempt limits. Any other storage error fails the request (HTTP 500); there is no in-memory fallback.
- Records carry their own expiry (Blobs has no automatic TTL). Expired records count as absent and are overwritten on next use. They are small and are not deleted automatically.
- In the function, mock/inbox email and `DEV_ALLOWED_EMAILS` are disabled. If required variables are missing, every request gets `503 server_misconfigured` and the function log lists the problem names (never values).
- Timeouts are shorter than locally (sheet lookup 4 s, SMTP 4 s connect / 6 s socket) so a slow dependency fails cleanly within the function time limit.

### 1. Create the site (Netlify UI)

1. *Add new site → Import an existing project → GitHub →* `partner-hub-auth`. Build settings are read from `netlify.toml` (`npm run build:netlify`, publish `dist`, functions `netlify/functions`, Node 22).
2. Under *Site configuration → Build & deploy*, turn off **deploy previews** and **branch deploys** (or scope the secrets below to Production only), so preview builds can't send real email.

### 2. Environment variables

*Site configuration → Environment variables.* For each secret tick **Contains secret values**, set scope to **Functions**, and set it for the **Production** context. Use new values for `OTP_SECRET` and `SESSION_SECRET` (at least 32 random characters each, different from each other and from your local `.env`), for example `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.

| Variable | Notes |
|---|---|
| `EMAIL_PROVIDER` | `smtp` |
| `SMTP_HOST` | Zoho SMTP host for the mailbox's data centre |
| `SMTP_PORT` | `465` |
| `SMTP_USER` | The sending mailbox |
| `SMTP_PASS` | **Secret.** Zoho app-specific password |
| `OTP_FROM_EMAIL` | `Display Name <SMTP_USER address>` |
| `OTP_SECRET` | **Secret.** New random value |
| `SESSION_SECRET` | **Secret.** New random value |
| `ACCESS_SHEET_ID` | The access-list sheet ID |
| `SESSION_TTL_HOURS`, `ACCESS_RECHECK_MINUTES` | Optional (defaults 24 and 30) |

Do not set `DEV_ALLOWED_EMAILS` or `PORT`. Netlify Blobs needs no variables. `.env` is never uploaded: it is git-ignored and not part of the build output.

### 3. Custom domain `partners.lumberfi.com`

1. In the site: *Domain management → Add a domain →* `partners.lumberfi.com`. Netlify shows the target `<site-name>.netlify.app`.
2. DNS for `lumberfi.com` is hosted at Wix. In Wix: *Domains → lumberfi.com → Manage DNS Records*, add **CNAME** host `partners` → `<site-name>.netlify.app`. Change nothing else (no nameserver change). Add a TXT verification record too if Netlify asks for one.
3. Netlify issues the HTTPS certificate automatically once DNS resolves.

### 4. After the first deploy

Open `https://partners.lumberfi.com/` and sign in with an address from the access sheet. If sign-in fails, check *Logs → Functions → auth* for `[config]` or `email delivery failed` lines.

## Known limits

- Locally, OTP and rate-limit state is held in memory. Restarting the local server cancels pending codes (fails safe). On Netlify it is in Netlify Blobs.
- The library page still loads collateral directly from the public Google Sheets, exactly as before. The sheets themselves remain readable by anyone with their IDs; that is unchanged and outside this module.
