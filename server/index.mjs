/* Local server entry point.
   npm run dev   -> Vite dev server (hot reload) + API, one URL
   npm start     -> built files from dist/ + API (run `npm run build` first) */
import http from "node:http";
import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadConfig, configProblems } from "./config.mjs";
import { createMemoryStore } from "./store.mjs";
import { createSheetAccessCheck } from "./access.mjs";
import { createEmailSender, checkResendSender, checkSmtpLogin } from "./email.mjs";
import { createService } from "./service.mjs";
import { createApp } from "./app.mjs";
import { createDevInbox } from "./dev-inbox.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dev = process.argv.includes("--dev");

const envFile = path.join(root, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);
else console.warn("No .env file found. Run `npm run setup` first.");

const cfg = loadConfig(process.env, { dev });
const problems = configProblems(cfg);
if (problems.length) {
  console.error("\nConfiguration problems in .env:\n  - " + problems.join("\n  - ") + "\n");
  process.exit(1);
}

// configProblems() already refused EMAIL_PROVIDER=inbox outside `npm run dev`.
const devInbox = cfg.emailProvider === "inbox" ? createDevInbox() : null;

const service = createService({
  cfg,
  store: createMemoryStore(),
  sendEmail: createEmailSender(cfg, { outboxDir: path.join(root, ".dev-outbox"), inbox: devInbox }),
  checkAccess: createSheetAccessCheck(cfg),
});

let vite = null;
let distDir = null;
if (dev) {
  const { createServer } = await import("vite");
  vite = await createServer({ root, server: { middlewareMode: true }, appType: "spa" });
} else {
  distDir = path.join(root, "dist");
  if (!existsSync(path.join(distDir, "index.html"))) {
    console.error("dist/ not found. Run `npm run build` first, or use `npm run dev`.");
    process.exit(1);
  }
}

const handler = createApp({ service, legacyAppFile: path.join(root, "app", "index.html"), vite, distDir, devInbox });

// Loopback only (IPv4 + IPv6): reachable from this PC only, never from the network.
// Browsers may resolve "localhost" to either 127.0.0.1 or ::1, so listen on both.
http.createServer(handler)
  .on("error", err => {
    console.error(err.code === "EADDRINUSE" ? `Port ${cfg.port} is already in use. Stop the other server or set PORT in .env.` : err.message);
    process.exit(1);
  })
  .listen(cfg.port, "127.0.0.1", () => {
    console.log(`\n  Partner Hub Auth (${dev ? "dev" : "built"}) running at  http://localhost:${cfg.port}/`);
    console.log(cfg.emailProvider === "mock"
      ? "  Email provider: mock  (no real emails; codes print here)"
      : cfg.emailProvider === "inbox"
        ? `  Email provider: inbox  (no real emails; read codes at http://localhost:${cfg.port}/dev-inbox)`
        : `  Email provider: ${cfg.emailProvider}  (real emails from ${cfg.fromEmail}; codes are never printed)`);
    if (cfg.devAllowed.size) console.log(`  DEV_ALLOWED_EMAILS active: ${cfg.devAllowed.size} test address(es)`);
    console.log("");
    // Read-only sender check; reports only, never changes the provider (no fallback).
    if (cfg.emailProvider === "resend") {
      checkResendSender(cfg).then(r => {
        if (r.ok) console.log(`  Resend sender check: OK, ${r.message}\n`);
        else console.error(`  Resend sender check: ${r.ok === false ? "PROBLEM" : "UNKNOWN"}, ${r.message}\n`);
      });
    }
    // SMTP: connect + login only (sends nothing); reports only, no fallback.
    if (cfg.emailProvider === "smtp") {
      checkSmtpLogin(cfg).then(r => {
        if (r.ok) console.log(`  SMTP login check: OK, ${r.message}\n`);
        else console.error(`  SMTP login check: PROBLEM, ${r.message}\n`);
      });
    }
  });
http.createServer(handler)
  .on("error", () => { /* IPv6 loopback unavailable: IPv4 listener is enough */ })
  .listen(cfg.port, "::1");
