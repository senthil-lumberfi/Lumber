/* Netlify Blobs store tests. They drive the REAL @netlify/blobs client against a
   small in-process fake of the Blobs edge API (ETags, If-Match, If-None-Match,
   412), so the conditional-write handling is tested end to end.
   No network, no Netlify account, no email. Run: npm test */
process.env.NODE_ENV = "test"; // @netlify/blobs: 1 ms instead of 5 s between its own retries
import { test } from "node:test";
import assert from "node:assert/strict";

const { createBlobStore, StoreError, StoreConflictError } = await import("../server/store-blobs.mjs");
const { createService } = await import("../server/service.mjs");
const { loadConfig } = await import("../server/config.mjs");

const EDGE = "https://edge.blobs.test";
const UNCACHED = "https://uncached.blobs.test";

/* Fake Blobs edge: keeps entries with ETags and enforces preconditions. */
function fakeBlobs({ latency = 0 } = {}) {
  const data = new Map(); // path -> { body, etag }
  let seq = 0;
  const log = [];
  const failPuts = []; // queued statuses to return for the next PUTs
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  async function fetchImpl(url, init = {}) {
    const u = new URL(url);
    const method = String(init.method || "get").toUpperCase();
    const h = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    log.push({ method, origin: u.origin, path: u.pathname, ifMatch: h["if-match"], ifNoneMatch: h["if-none-match"] });
    if (latency) await sleep(Math.random() * latency);

    if (method === "GET") {
      const e = data.get(u.pathname);
      if (!e) return new Response(null, { status: 404 });
      return new Response(e.body, { status: 200, headers: { etag: e.etag, "content-type": "application/json" } });
    }
    if (method === "PUT") {
      if (failPuts.length) return new Response("fail", { status: failPuts.shift() });
      const cur = data.get(u.pathname);
      if (h["if-none-match"] === "*" && cur) return new Response(null, { status: 412 });
      if (h["if-match"] && (!cur || cur.etag !== h["if-match"])) return new Response(null, { status: 412 });
      const etag = `"e${++seq}"`;
      data.set(u.pathname, { body: typeof init.body === "string" ? init.body : String(init.body), etag });
      return new Response(null, { status: 200, headers: { etag } });
    }
    return new Response(null, { status: 405 });
  }
  return { fetchImpl, data, log, failPuts };
}

function makeStore(fake, extra = {}) {
  return createBlobStore({
    storeOptions: { siteID: "site123", token: "test-token", edgeURL: EDGE, uncachedEdgeURL: UNCACHED },
    fetchImpl: fake.fetchImpl,
    sleep: async () => {},
    ...extra,
  });
}

const incr = rec => {
  const n = (rec?.n || 0) + 1;
  return { result: n, write: { value: { n }, ttlMs: 60_000 } };
};

test("blobs: create, update, read back; every read is strong, every write is conditional", async () => {
  const fake = fakeBlobs();
  const store = makeStore(fake);
  assert.equal(await store.get("k1"), null);
  assert.equal(await store.update("k1", incr), 1);
  assert.equal(await store.update("k1", incr), 2);
  assert.deepEqual(await store.get("k1"), { n: 2 });

  const gets = fake.log.filter(r => r.method === "GET");
  const puts = fake.log.filter(r => r.method === "PUT");
  assert.ok(gets.length >= 3 && gets.every(r => r.origin === UNCACHED), "reads must use the uncached (strong) edge");
  assert.equal(puts[0].ifNoneMatch, "*", "first write is create-only");
  assert.ok(puts.slice(1).every(r => r.ifMatch), "later writes require the ETag that was read");
  assert.ok(puts.every(r => r.ifMatch || r.ifNoneMatch === "*"), "no unconditional write");
});

test("blobs: no write when the callback returns no `write`", async () => {
  const fake = fakeBlobs();
  const store = makeStore(fake);
  assert.equal(await store.update("k", () => ({ result: "blocked" })), "blocked");
  assert.equal(fake.log.filter(r => r.method === "PUT").length, 0);
});

test("blobs: 50 parallel increments on one key all land exactly once", async () => {
  const fake = fakeBlobs({ latency: 3 });
  const store = makeStore(fake, { maxAttempts: 200 });
  const results = await Promise.all(Array.from({ length: 50 }, () => store.update("counter", incr)));
  assert.deepEqual(await store.get("counter"), { n: 50 });
  assert.deepEqual([...results].sort((a, b) => a - b), Array.from({ length: 50 }, (_, i) => i + 1));
  assert.ok(fake.log.some(r => r.method === "PUT") , "writes happened");
});

test("blobs: a 5xx on a conditional write is an error, never treated as success", async () => {
  const fake = fakeBlobs();
  const store = makeStore(fake);
  await store.update("k", incr);
  fake.failPuts.push(500, 500, 500, 500, 500, 500); // the library retries 5 times, then gives up
  await assert.rejects(store.update("k", incr), err => err instanceof StoreError && /HTTP 500/.test(err.message));
  assert.deepEqual(await store.get("k"), { n: 1 }, "value unchanged");
});

test("blobs: other non-2xx statuses (403, 400) also throw", async () => {
  for (const status of [400, 401, 404]) {
    const fake = fakeBlobs();
    const store = makeStore(fake);
    fake.failPuts.push(status);
    await assert.rejects(store.update("k", incr), StoreError);
  }
});

test("blobs: endless conflicts give up with StoreConflictError (no blind write)", async () => {
  const fake = fakeBlobs();
  const store = makeStore(fake, { maxAttempts: 4 });
  await store.update("k", incr);
  const only = () => { assert.equal(fake.data.size, 1); return [...fake.data.values()][0]; };
  const etagBefore = only().etag;
  fake.failPuts.push(412, 412, 412, 412);
  await assert.rejects(store.update("k", incr), StoreConflictError);
  assert.equal(only().etag, etagBefore);
  assert.equal(fake.log.filter(r => r.method === "PUT").length, 5);
});

test("blobs: an expired record reads as absent and is replaced with If-Match (not create)", async () => {
  let t = 1_000_000;
  const fake = fakeBlobs();
  const store = makeStore(fake, { now: () => t });
  await store.update("k", rec => ({ result: 0, write: { value: { n: 7 }, ttlMs: 1000 } }));
  t += 1001;
  assert.equal(await store.get("k"), null);
  let seen = "unset";
  await store.update("k", rec => { seen = rec; return incr(rec); });
  assert.equal(seen, null);
  assert.deepEqual(await store.get("k"), { n: 1 });
  assert.ok(fake.log.filter(r => r.method === "PUT").at(-1).ifMatch, "overwrite of an existing (expired) blob is conditional");
});

test("blobs: strong consistency is required (no uncached edge -> error, not a stale read)", async () => {
  const store = createBlobStore({ storeOptions: { siteID: "s", token: "t", edgeURL: EDGE }, fetchImpl: fakeBlobs().fetchImpl });
  await assert.rejects(store.update("k", incr));
});

test("blobs: without a Netlify Blobs environment the store throws (no memory fallback)", async () => {
  const store = createBlobStore();
  await assert.rejects(store.update("k", incr), /siteID|token|environment/i);
});

test("service on blobs: parallel wrong guesses can't exceed the 5-attempt limit", async () => {
  const fake = fakeBlobs({ latency: 3 });
  const store = makeStore(fake, { maxAttempts: 200 });
  const cfg = loadConfig({
    OTP_SECRET: "o".repeat(40), SESSION_SECRET: "s".repeat(40),
    ACCESS_SHEET_ID: "x".repeat(30), OTP_FROM_EMAIL: "a@b.co", EMAIL_PROVIDER: "smtp",
  }, { dev: false });
  const outbox = [];
  const svc = createService({
    cfg, store, log: { warn() {}, error() {}, log() {} },
    checkAccess: async () => ({ allowed: true, company: "Acme" }),
    sendEmail: async (to, otp) => { outbox.push(otp); },
  });
  const r = await svc.sendOtp({ email: "p@acme.com", ip: "1.2.3.4" });
  assert.equal(r.status, 200);
  const code = outbox[0];
  const wrong = String((Number(code) + 1) % 1e6).padStart(6, "0");

  const results = await Promise.all(Array.from({ length: 20 }, () => svc.verifyOtp({ email: "p@acme.com", otp: wrong })));
  const incorrect = results.filter(x => x.body.error === "incorrect").length;
  assert.equal(incorrect, 4, "exactly 4 'incorrect' answers, then locked");
  assert.ok(results.every(x => x.status !== 200));
  // Even the right code is refused after the lockout.
  const after = await svc.verifyOtp({ email: "p@acme.com", otp: code });
  assert.notEqual(after.status, 200);
  // Nothing stored contains the code or the raw email.
  const dump = [...fake.data.entries()].map(([k, v]) => k + v.body).join("\n");
  assert.ok(!dump.includes(code) && !dump.includes("p@acme.com") && !dump.includes("1.2.3.4"));
});

test("service on blobs: cooldown holds under parallel send requests (one email only)", async () => {
  const fake = fakeBlobs({ latency: 3 });
  const store = makeStore(fake, { maxAttempts: 200 });
  const cfg = loadConfig({
    OTP_SECRET: "o".repeat(40), SESSION_SECRET: "s".repeat(40),
    ACCESS_SHEET_ID: "x".repeat(30), OTP_FROM_EMAIL: "a@b.co", EMAIL_PROVIDER: "smtp",
  }, { dev: false });
  const outbox = [];
  const svc = createService({
    cfg, store, log: { warn() {}, error() {}, log() {} },
    checkAccess: async () => ({ allowed: true, company: "Acme" }),
    sendEmail: async (to, otp) => { outbox.push(otp); },
  });
  const results = await Promise.all(Array.from({ length: 10 }, () => svc.sendOtp({ email: "p@acme.com", ip: "9.9.9.9" })));
  assert.equal(results.filter(r => r.status === 200).length, 1);
  assert.equal(results.filter(r => r.body.error === "cooldown").length, 9);
  assert.equal(outbox.length, 1);
});
