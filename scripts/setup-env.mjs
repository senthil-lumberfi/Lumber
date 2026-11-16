/* Creates .env from .env.example with fresh random secrets.
   Never overwrites an existing .env. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(root, ".env");

if (existsSync(target)) {
  console.log(".env already exists. Left unchanged.");
  process.exit(0);
}

const secret = () => randomBytes(48).toString("base64url");
const text = readFileSync(path.join(root, ".env.example"), "utf8")
  .replace(/^OTP_SECRET=.*$/m, `OTP_SECRET=${secret()}`)
  .replace(/^SESSION_SECRET=.*$/m, `SESSION_SECRET=${secret()}`);

writeFileSync(target, text, { flag: "wx" });
console.log("Created .env with new OTP_SECRET and SESSION_SECRET (EMAIL_PROVIDER=mock).");
