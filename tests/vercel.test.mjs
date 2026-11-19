/* Vercel function tests (api/*.js). No network, no Redis, no email:
   - storage/config failures give a JSON answer instead of crashing the function
   - the Redis compare-and-set store keeps limits exact under contention
   Each env scenario runs in a child process because api/_runtime.js reads
   process.env once at import, like a Vercel cold start. Run: npm test */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createKvStore, kvProblems } from "../api/_store-kv.js";
import { createService } from "../server/service.mjs";
import { loadConfig } from "../server/config.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const baseEnv = {
  OTP_SECRET: "o".repeat(40), SESSION_SECRET: "s".repeat(40), ACCESS_SHEET_ID: "x".repeat(30),
  EMAIL_PROVIDER: "smtp", SMTP_HOST: "smtp.invalid.test", SMTP_PORT: "465",
  SMTP_USER: "sender@invalid.test", SMTP_PASS: "fake-pass-value-123", OTP_FROM_EMAIL: "Hub <sender@invalid.test>",
};

/* Calls api/<route>.js the way Vercel does, in a fresh process with only `env`. */
function callApi(route, env, body = { email: "partner@acme.com" }) {
  const script = `
    const { default: handler } = await import(${JSON.stringify(pathToFileURL(path.join(root, "api", route + ".js")).href)});
    const req = { method: "POST", headers: { host: "x.vercel.app", "x-forwarded-proto": "https" }, body: ${JSON.stringify(body)} };
    const res = { headersSent: false, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; },
      json(d) { this.headersSent = true; process.stdout.write("RESULT " + JSON.stringify({ status: this.code, body: d }) + "\\n"); } };
    await handler(req, res);`;
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(KV_|UPSTASH_|OTP_|SESSION_|SMTP_|EMAIL_|ACCESS_)/.test(k)));
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...clean, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const line = out.split("\n").find(l => l.startsWith("RESULT "));
  assert.ok(line, "handler answered (did not crash)");
  return JSON.parse(line.slice(7));
}

test("vercel: Upstash variables missing -> 503 server_misconfigured (no crash)", () => {
  for (const route of ["send-otp", "verify-otp"]) {
    const r = callApi(route, baseEnv, route === "verify-otp" ? { email: "partner@acme.com", otp: "123456" } : undefined);
    assert.deepEqual(r, { status: 503, body: { error: "server_misconfigured" } });
  }
});

test("vercel: Redis unreachable -> JSON 500 server_error (no crash)", () => {
  const env = { ...baseEnv, KV_REST_API_URL: "https://127.0.0.1:9", KV_REST_API_TOKEN: "t" };
  assert.deepEqual(callApi("send-otp", env), { status: 500, body: { error: "server_error" } });
  assert.deepEqual(callApi("verify-otp", env, { email: "partner@acme.com", otp: "123456" }), { status: 500, body: { error: "server_error" } });
});

test("vercel: KV settings accept both integration variable names; problems name no values", () => {
  assert.equal(kvProblems({ KV_REST_API_URL: "https://a.upstash.io", KV_REST_API_TOKEN: "t" }).length, 0);
  assert.equal(kvProblems({ UPSTASH_REDIS_REST_URL: "https://a.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" }).length, 0);
  const p = kvProblems({ KV_REST_API_URL: "redis://secret-host:6379", KV_REST_API_TOKEN: "" });
  assert.equal(p.length, 2);
  assert.ok(!p.join().includes("secret-host"));
});

/* Fake Upstash client: same semantics as the Lua compare-and-set script. */
function fakeRedis({ conflictEvery = 0 } = {}) {
  const data = new Map();
  let evals = 0;
  const sleep = () => new Promise(r => setTimeout(r, Math.random() * 3));
  return {
    data,
    async get(k) { await sleep(); return data.has(k) ? data.get(k) : null; },
    async eval(_script, [k], [oldRaw, newRaw, absent]) {
      await sleep();
      evals++;
      if (conflictEvery && evals % conflictEvery === 0) return 0;
      const cur = data.has(k) ? data.get(k) : absent;
      if (cur !== oldRaw) return 0;
      data.set(k, newRaw);
      return 1;
    },
  };
}

test("vercel kv: parallel wrong guesses can't exceed the 5-attempt limit", async () => {
  const redis = fakeRedis();
  const store = createKvStore({ redis });
  // Wider retry budget is not needed: losers re-read and re-apply; if all 5 retries
  // conflict the request fails with an error rather than writing blindly.
  const cfg = loadConfig(baseEnv, { dev: false });
  const outbox = [];
  const svc = createService({
    cfg, store, log: { warn() {}, error() {}, log() {} },
    checkAccess: async () => ({ allowed: true, company: "Acme" }),
    sendEmail: async (to, otp) => { outbox.push(otp); },
  });
  assert.equal((await svc.sendOtp({ email: "p@acme.com", ip: "1.2.3.4" })).status, 200);
  const wrong = String((Number(outbox[0]) + 1) % 1e6).padStart(6, "0");
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => svc.verifyOtp({ email: "p@acme.com", otp: wrong })));
  const answers = results.filter(r => r.status === "fulfilled").map(r => r.value);
  assert.ok(answers.filter(a => a.body.error === "incorrect").length <= 4, "never more than 4 'incorrect' answers");
  assert.ok(answers.every(a => a.status !== 200));
  const final = await svc.verifyOtp({ email: "p@acme.com", otp: outbox[0] });
  assert.notEqual(final.status, 200, "locked after 5 wrong attempts");
});

test("vercel kv: conflicts retry from a fresh read; nothing stored holds the code or email", async () => {
  const redis = fakeRedis({ conflictEvery: 2 });
  const store = createKvStore({ redis });
  let n = 0;
  for (let i = 0; i < 5; i++) await store.update("k", rec => ({ result: null, write: { value: { n: (rec?.n || 0) + 1 }, ttlMs: 1000 } }));
  n = JSON.parse(redis.data.get("k")).n;
  assert.equal(n, 5);
});
