/* Regression tests for two OTP flow issues:
     1. The code screen showed an "expired" alert and locked the input on its own
        when a browser timer ran out, before the user submitted anything.
     2. Re-entering the same email after leaving the code screen was blocked by
        the resend cooldown ("Please wait ... before requesting another code").
   UI: the real React components are bundled with esbuild (Vite's own) and
   rendered with react-dom/server. Server: the service with a fake clock, and the
   local HTTP server. No network, no real email. Run: npm test */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { loadConfig } from "../server/config.mjs";
import { createMemoryStore } from "../server/store.mjs";
import { createService } from "../server/service.mjs";
import { createApp } from "../server/app.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const quiet = { warn() {}, error() {}, log() {} };
const A = "partner@acme.com";
const B = "other@acme.com";

/* ---------------- UI (real components) ---------------- */
let ui, React, renderToStaticMarkup, tmp;
before(async () => {
  const esbuild = require("esbuild");
  tmp = mkdtempSync(path.join(os.tmpdir(), "otp-ui-"));
  const outfile = path.join(tmp, "ui.mjs");
  await esbuild.build({
    stdin: {
      contents: `export { default as OtpStep } from "./src/steps/OtpStep.jsx";
                 export { errorMessage, CODE_DEAD } from "./src/messages.jsx";
                 export { sendOtp } from "./src/api.js";`,
      resolveDir: root, loader: "js",
    },
    bundle: true, format: "esm", platform: "node", outfile, logLevel: "silent",
    jsx: "automatic", external: ["react", "react/jsx-runtime", "react-dom"],
    define: { "import.meta.env": "{}" },
    nodePaths: [path.join(root, "node_modules")],
  });
  // Resolve react from the project, not the temp dir.
  const src = readFileSync(outfile, "utf8")
    .replaceAll('from "react/jsx-runtime"', `from ${JSON.stringify(pathToFileURL(require.resolve("react/jsx-runtime")).href)}`)
    .replaceAll('from "react"', `from ${JSON.stringify(pathToFileURL(require.resolve("react")).href)}`);
  const { writeFileSync } = await import("node:fs");
  writeFileSync(outfile, src);
  ui = await import(pathToFileURL(outfile).href);
  React = (await import("react")).default;
  ({ renderToStaticMarkup } = await import("react-dom/server"));
});
after(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); });

function renderOtp(pending) {
  return renderToStaticMarkup(React.createElement(ui.OtpStep, {
    pending, onResent() {}, onVerified() {}, onBack() {},
  }));
}

test("UI: after the code's lifetime passes, no expiry alert appears before Verify is clicked", () => {
  const past = Date.now() - 120_000;
  const html = renderOtp({ email: A, expiresAt: past, resendAt: past });
  assert.doesNotMatch(html, /expired/i, "no automatic expiry message");
  assert.doesNotMatch(html, /role="(alert|status)"/, "no alert or status box");
});

test("UI: the code input stays editable after expiry", () => {
  const past = Date.now() - 120_000;
  const html = renderOtp({ email: A, expiresAt: past, resendAt: past });
  const input = html.match(/<input[^>]*id="otp"[^>]*>/)?.[0];
  assert.ok(input, "code input rendered");
  assert.doesNotMatch(input, /\sdisabled/, "input is not disabled");
  assert.match(html, /Resend code</, "Resend is available once the cooldown has passed");
});

test("UI: a fresh code renders the same way (no alert, editable input, resend countdown)", () => {
  const html = renderOtp({ email: A, expiresAt: Date.now() + 60_000, resendAt: Date.now() + 60_000 });
  assert.doesNotMatch(html.match(/<input[^>]*id="otp"[^>]*>/)[0], /\sdisabled/);
  assert.doesNotMatch(html, /role="(alert|status)"/);
  assert.match(html, /Resend code in \d+s/);
});

test("UI: the server's expired reply shows 'OTP expired. Please resend OTP.'", () => {
  assert.equal(ui.errorMessage({ error: "expired" }, A), "OTP expired. Please resend OTP.");
  assert.ok(ui.CODE_DEAD.has("expired"));
});

test("UI: the email screen sends intent 'start'; Resend sends no intent", async () => {
  const bodies = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => { bodies.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); };
  try {
    await ui.sendOtp(A, "start");
    await ui.sendOtp(A);
  } finally { globalThis.fetch = orig; }
  assert.deepEqual(bodies, [{ email: A, intent: "start" }, { email: A }]);
  const emailStep = readFileSync(path.join(root, "src/steps/EmailStep.jsx"), "utf8");
  const otpStep = readFileSync(path.join(root, "src/steps/OtpStep.jsx"), "utf8");
  assert.match(emailStep, /sendOtp\(value, "start"\)/);
  assert.match(otpStep, /sendOtp\(email\)/);
  assert.doesNotMatch(otpStep, /sendOtp\([^)]*"start"/, "Resend never claims a fresh start");
});

test("UI: Resend clears the stale error AND the dead-code state before the request (no flash)", () => {
  // The status box renders when `dead && !error`. Clearing only `error` at the
  // start of resend revealed it for the whole send-otp request.
  const src = readFileSync(path.join(root, "src/steps/OtpStep.jsx"), "utf8");
  const body = src.slice(src.indexOf("async function resend()"), src.indexOf("return (", src.indexOf("async function resend()")));
  const beforeRequest = body.slice(0, body.indexOf("await sendOtp("));
  assert.match(beforeRequest, /setError\(null\)/, "error cleared before the request");
  assert.match(beforeRequest, /setDead\(false\)/, "dead-code box cleared before the request");
  const afterRequest = body.slice(body.indexOf("await sendOtp("));
  assert.match(afterRequest, /if \(r\.ok\)[\s\S]*setInfo\("A new code is on its way/, "success note only after success");
  assert.match(afterRequest, /else \{\s*setError\(errorMessage\(r\.data, email\)\)/, "resend failure shows its own error");
  assert.match(src, /\{dead && !error && \(/, "status box condition unchanged");
});

/* ---------------- service ---------------- */
function setup() {
  let t = 1_700_000_000_000;
  const cfg = loadConfig({
    OTP_SECRET: "o".repeat(40), SESSION_SECRET: "s".repeat(40),
    ACCESS_SHEET_ID: "x".repeat(30), OTP_FROM_EMAIL: "a@b.co", EMAIL_PROVIDER: "mock",
  }, { dev: true });
  const outbox = [];
  const svc = createService({
    cfg, store: createMemoryStore(() => t), now: () => t, log: quiet,
    checkAccess: async e => ([A, B].includes(e) ? { allowed: true, company: "Acme" } : { allowed: false }),
    sendEmail: async (to, otp) => { outbox.push({ to, otp }); },
  });
  const codeFor = e => outbox.filter(m => m.to === e).at(-1).otp;
  return { svc, cfg, outbox, codeFor, advance: ms => { t += ms; } };
}
const other = (a, b) => (a === b ? String((Number(a) + 1) % 1e6).padStart(6, "0") : a);

test("expiry is unchanged (60 s) and an expired code is rejected with 'expired', never signs in", async () => {
  const { svc, cfg, codeFor, advance } = setup();
  assert.equal(cfg.otpTtlMs, 60_000);
  assert.equal((await svc.sendOtp({ email: A, ip: "1", intent: "start" })).status, 200);
  advance(61_000);
  const r = await svc.verifyOtp({ email: A, otp: codeFor(A) });
  assert.deepEqual([r.status, r.body.error], [400, "expired"]);
  assert.equal(r.setSession, undefined);
  const again = await svc.verifyOtp({ email: A, otp: codeFor(A) });
  assert.notEqual(again.status, 200, "still never accepted");
});

test("Resend after the cooldown issues a new code and invalidates the old one", async () => {
  const { svc, codeFor, advance } = setup();
  await svc.sendOtp({ email: A, ip: "1", intent: "start" });
  const old = codeFor(A);
  advance(60_000);
  assert.equal((await svc.sendOtp({ email: A, ip: "1" })).status, 200);
  const fresh = codeFor(A);
  assert.notEqual((await svc.verifyOtp({ email: A, otp: other(old, fresh) })).status, 200, "old code rejected");
  assert.equal((await svc.verifyOtp({ email: A, otp: fresh })).status, 200, "new code works");
});

test("restart A -> B -> A within 60 s: A gets a new code at once; the old A code is dead", async () => {
  const { svc, outbox, codeFor, advance } = setup();
  await svc.sendOtp({ email: A, ip: "1", intent: "start" });
  const a1 = codeFor(A);
  advance(5000);
  assert.equal((await svc.sendOtp({ email: B, ip: "1", intent: "start" })).status, 200);
  advance(5000);
  const n = outbox.length;
  const r = await svc.sendOtp({ email: A, ip: "1", intent: "start" });
  assert.equal(r.status, 200, `blocked: ${r.body.error}`);
  assert.equal(outbox.length, n + 1, "a new email was sent");
  const a2 = codeFor(A);
  assert.notEqual((await svc.verifyOtp({ email: A, otp: other(a1, a2) })).status, 200, "previous code invalidated");
  assert.equal((await svc.verifyOtp({ email: A, otp: a2 })).status, 200, "only the new code is valid");
});

test("Resend within 60 s is still held by the cooldown (missing, 'resend' or unknown intent)", async () => {
  const { svc, advance } = setup();
  await svc.sendOtp({ email: A, ip: "1", intent: "start" });
  advance(10_000);
  for (const intent of [undefined, "resend", "START", "bogus"]) {
    const r = await svc.sendOtp({ email: A, ip: "1", intent });
    assert.deepEqual([r.status, r.body.error, r.body.retryAfter], [429, "cooldown", 50], `intent=${intent}`);
  }
  advance(50_000);
  assert.equal((await svc.sendOtp({ email: A, ip: "1" })).status, 200, "allowed once 60 s have passed");
});

test("fresh starts still count toward the 10/hour per-email limit", async () => {
  const { svc, advance } = setup();
  for (let i = 0; i < 10; i++) {
    assert.equal((await svc.sendOtp({ email: A, ip: `10.0.0.${i}`, intent: "start" })).status, 200, `start #${i + 1}`);
    advance(1000);
  }
  const r = await svc.sendOtp({ email: A, ip: "10.0.1.1", intent: "start" });
  assert.deepEqual([r.status, r.body.error], [429, "hourly_limit"]);
});

test("fresh starts still count toward the 30/hour per-IP limit", async () => {
  const { svc } = setup();
  for (let i = 0; i < 30; i++) {
    const r = await svc.sendOtp({ email: i % 2 ? A : B, ip: "9.9.9.9", intent: "start" });
    assert.notEqual(r.body.error, "rate_limited", `send #${i + 1}`);
  }
  const r = await svc.sendOtp({ email: A, ip: "9.9.9.9", intent: "start" });
  assert.deepEqual([r.status, r.body.error], [429, "rate_limited"]);
});

test("local HTTP server passes intent through: restart works, Resend keeps the cooldown", async () => {
  const { svc, codeFor } = setup();
  const server = http.createServer(createApp({ service: svc, legacyAppFile: path.join(root, "app", "index.html"), log: quiet }));
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async body => {
    const res = await fetch(base + "/api/send-otp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  try {
    assert.equal((await post({ email: A, intent: "start" })).status, 200);
    assert.equal((await post({ email: B, intent: "start" })).status, 200);
    const a1 = codeFor(A);
    assert.equal((await post({ email: A, intent: "start" })).status, 200, "same email re-entered is not blocked");
    assert.notEqual(codeFor(A), undefined);
    const resend = await post({ email: A });
    assert.deepEqual([resend.status, resend.data.error], [429, "cooldown"]);
    assert.ok(a1);
  } finally { server.close(); }
});
