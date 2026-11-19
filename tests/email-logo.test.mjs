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

test("both logo assets exist as PNGs", () => {
  for (const f of ["lumber-logo-mint-black.png", "lumber-logo-white-text.png"]) {
    const buf = readFileSync(new URL(`../public/${f}`, import.meta.url));
    assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], f);
  }
});

test("light variant: mint-black logo is the visible default, absolute https", () => {
  setEnv({ VERCEL_PROJECT_PRODUCTION_URL: "example-app.vercel.app" });
  const { html } = renderOtpEmail("123456", "60 seconds");
  const light = html.match(/<img class="lm-logo-light"[^>]*>/)?.[0];
  assert.ok(light);
  assert.match(light, /src="https:\/\/example-app\.vercel\.app\/lumber-logo-mint-black\.png"/);
  assert.match(light, /width="140" height="36" style="display:block;margin-bottom:24px"/);
  assert.equal(logoUrl(process.env, "light"), "https://example-app.vercel.app/lumber-logo-mint-black.png");
});

test("dark variant: white-text logo hidden by default, shown only by dark-mode CSS", () => {
  setEnv({ VERCEL_PROJECT_PRODUCTION_URL: "example-app.vercel.app" });
  const { html } = renderOtpEmail("123456", "60 seconds");
  const block = html.match(/<!--\[if !mso\]><!--><div class="lm-logo-dark"[^>]*>(<img[^>]*>)<\/div><!--<!\[endif\]-->/);
  assert.ok(block, "dark logo wrapped in hidden, non-Outlook-desktop block");
  assert.match(block[0], /style="display:none;max-height:0;overflow:hidden;mso-hide:all"/);
  assert.match(block[1], /src="https:\/\/example-app\.vercel\.app\/lumber-logo-white-text\.png"/);
  assert.match(block[1], /width="108" height="36" style="display:block;margin-bottom:24px;border:0"/);
  assert.equal(logoUrl(process.env, "dark"), "https://example-app.vercel.app/lumber-logo-white-text.png");
  // swap rules: prefers-color-scheme (Apple/iOS Mail) and [data-ogsc] (Outlook.com/apps)
  const dark = html.match(/@media \(prefers-color-scheme:dark\)\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(dark, /\.lm-logo-light\{display:none!important\}/);
  assert.match(dark, /\.lm-logo-dark\{display:block!important/);
  // Outlook marks the darkened card (an ancestor of the logo) with data-ogsb.
  assert.match(html, /\[data-ogsb\] \.lm-logo-light,\[data-ogsc\] \.lm-logo-light\{display:none!important\}/);
  assert.match(html, /\[data-ogsb\] \.lm-logo-dark,\[data-ogsc\] \.lm-logo-dark\{display:block!important/);
});

test("Outlook dark mode: an ancestor of the logo carries a background (gets data-ogsb), none carries text colour", () => {
  setEnv({ VERCEL_PROJECT_PRODUCTION_URL: "example-app.vercel.app" });
  const { html } = renderOtpEmail("123456", "60 seconds");
  const before = html.slice(html.indexOf("<body"), html.indexOf('<img class="lm-logo-light"'));
  const card = before.match(/<table class="lm-card"[^>]*style="([^"]*)"/)?.[1] ?? "";
  assert.match(card, /background:#FFFFFF/);
  // no ancestor sets a text colour, which is why [data-ogsc] alone could not match
  assert.ok(![...before.matchAll(/style="([^"]*)"/g)].some(m => /(^|;)color:/.test(m[1])));
});

test("every logo src uses the same absolute https origin", () => {
  setEnv({ SITE_URL: "partners.example.com" });
  const srcs = [...renderOtpEmail("123456", "60 seconds").html.matchAll(/<img[^>]+src="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(srcs, [
    "https://partners.example.com/lumber-logo-mint-black.png",
    "https://partners.example.com/lumber-logo-white-text.png",
  ]);
});

test("no origin configured: img tag omitted, rest of email intact", () => {
  setEnv({});
  const { html, text } = renderOtpEmail("123456", "60 seconds");
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("123456") && text.includes("123456"));
});
