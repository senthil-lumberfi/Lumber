/* OTP email logo URL: must be an absolute HTTPS URL to public/lumber-logo-mint-black.png
   on a publicly reachable origin. No network access. */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { renderOtpEmail, logoUrl } from "../server/email.mjs";

const KEYS = ["SITE_URL", "VERCEL_PROJECT_PRODUCTION_URL", "VERCEL_URL"];
const saved = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
afterEach(() => {
  for (const k of KEYS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
});
function setEnv(vals) {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, vals);
}
const imgSrc = html => html.match(/<img[^>]+src="([^"]+)"/)?.[1] ?? null;

test("logo asset exists and is a PNG", () => {
  const file = new URL("../public/lumber-logo-mint-black.png", import.meta.url);
  assert.ok(existsSync(file));
  assert.deepEqual([...readFileSync(file).subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});

test("Vercel production domain is used when SITE_URL is unset", () => {
  setEnv({ VERCEL_PROJECT_PRODUCTION_URL: "example-app.vercel.app", VERCEL_URL: "example-app-abc123-team.vercel.app" });
  assert.equal(imgSrc(renderOtpEmail("123456", "60 seconds").html), "https://example-app.vercel.app/lumber-logo-mint-black.png");
});

test("protected per-deployment VERCEL_URL is never used", () => {
  setEnv({ VERCEL_URL: "example-app-abc123-team.vercel.app" });
  const { html } = renderOtpEmail("123456", "60 seconds");
  assert.equal(imgSrc(html), null);
  assert.ok(!html.includes("abc123"));
});

test("SITE_URL wins and is normalised to an absolute https origin", () => {
  for (const v of ["https://partners.example.com", "https://partners.example.com/", "partners.example.com", " partners.example.com/ "]) {
    setEnv({ SITE_URL: v, VERCEL_PROJECT_PRODUCTION_URL: "example-app.vercel.app" });
    assert.equal(logoUrl(), "https://partners.example.com/lumber-logo-mint-black.png", v);
  }
});

test("non-https or invalid SITE_URL falls back instead of emitting a bad URL", () => {
  setEnv({ SITE_URL: "http://partners.example.com", VERCEL_PROJECT_PRODUCTION_URL: "example-app.vercel.app" });
  assert.equal(logoUrl(), "https://example-app.vercel.app/lumber-logo-mint-black.png");
  setEnv({ SITE_URL: "localhost" });
  assert.equal(logoUrl(), "");
});

test("no origin configured: img tag omitted, rest of email intact", () => {
  setEnv({});
  const { html, text } = renderOtpEmail("123456", "60 seconds");
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("123456") && text.includes("123456"));
});
