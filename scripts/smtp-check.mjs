/* npm run smtp:check
   Connects to the SMTP server from .env and logs in. Sends NO email.
   Prints settings without the password. Exit code 0 = login OK. */
import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadConfig, configProblems } from "../server/config.mjs";
import { checkSmtpLogin } from "../server/email.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.join(root, ".env");
if (!existsSync(envFile)) { console.error("No .env file found."); process.exit(1); }
process.loadEnvFile(envFile);

const cfg = loadConfig({ ...process.env, EMAIL_PROVIDER: "smtp" }, { dev: true });
console.log(`SMTP_HOST=${cfg.smtpHost || "(empty)"}  SMTP_PORT=${cfg.smtpPort}  SMTP_USER=${cfg.smtpUser || "(empty)"}  SMTP_PASS=${cfg.smtpPass ? "(set, hidden)" : "(empty)"}`);
console.log(`OTP_FROM_EMAIL=${cfg.fromEmail || "(empty)"}`);

const problems = configProblems(cfg);
if (problems.length) {
  console.error("\nConfiguration problems:\n  - " + problems.join("\n  - "));
  process.exit(1);
}

const r = await checkSmtpLogin(cfg);
console.log(`\nSMTP login check: ${r.ok ? "OK" : "FAILED"}, ${r.message}`);
console.log("No email was sent.");
process.exit(r.ok ? 0 : 1);
