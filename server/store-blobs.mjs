/* Persistent OTP / rate-limit store on Netlify Blobs (production on Netlify).

   Safety rules:
   - Every read uses strong consistency (the library throws if the uncached edge
     URL is unavailable, so a stale read can't happen silently).
   - Every write is conditional: If-Match <etag> when the record exists,
     If-None-Match * when it doesn't. There is no unconditional write path.
   - A 412 (someone else wrote first) re-reads and re-applies the update.
   - Success is decided from the real HTTP status, not the library's `modified`
     flag: @netlify/blobs reports ANY non-412 status on a conditional write as
     modified: true, which would hide a 5xx. Anything but 2xx / 412 throws.
   - Records carry their own expiry (Blobs has no TTL); expired = absent.
   Keys are HMACs (see crypto.storeKey), so no raw email or IP is stored. */
import { getStore } from "@netlify/blobs";

export const BLOB_STORE_NAME = "partner-hub-auth-otp";

export class StoreError extends Error {
  constructor(message) { super(message); this.name = "StoreError"; }
}
export class StoreConflictError extends StoreError {
  constructor(message) { super(message); this.name = "StoreConflictError"; }
}

const defaultSleep = ms => new Promise(r => setTimeout(r, ms));

export function createBlobStore({
  name = BLOB_STORE_NAME,
  now = Date.now,
  maxAttempts = 8,
  storeOptions = {},          // tests only: siteID, token, edgeURL, uncachedEdgeURL
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
} = {}) {
  // A fresh client per operation, with a fetch wrapper that records the final
  // status of each PUT (after the library's own retries).
  function open() {
    const puts = [];
    const store = getStore({
      ...storeOptions,
      name,
      consistency: "strong",
      fetch: async (url, init) => {
        const res = await fetchImpl(url, init);
        if (String(init?.method || "").toLowerCase() === "put") puts.push(res.status);
        return res;
      },
    });
    return { store, puts };
  }

  async function readRecord(store, key) {
    const r = await store.getWithMetadata(key, { type: "json", consistency: "strong" });
    if (!r) return { etag: undefined, exists: false, value: null };
    if (!r.etag) throw new StoreError("blob read returned no ETag; refusing to write without a precondition");
    const live = r.data && typeof r.data === "object" && typeof r.data.until === "number" && r.data.until > now();
    return { etag: r.etag, exists: true, value: live ? r.data.v : null };
  }

  return {
    async get(key) {
      const { store } = open();
      return (await readRecord(store, key)).value;
    },

    async update(key, fn) {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const { store, puts } = open();
        const cur = await readRecord(store, key);
        const out = await fn(cur.value === null ? null : structuredClone(cur.value));
        if (!out.write) return out.result;

        const record = { v: out.write.value, until: now() + out.write.ttlMs };
        const condition = cur.exists ? { onlyIfMatch: cur.etag } : { onlyIfNew: true };
        await store.setJSON(key, record, condition);

        const status = puts[puts.length - 1];
        if (status >= 200 && status < 300) return out.result;
        if (status === 412) {
          // Lost the race: back off with jitter, then re-read and re-apply.
          await sleep(10 * attempt + Math.floor(Math.random() * 40));
          continue;
        }
        throw new StoreError(`blob write failed (HTTP ${status ?? "no response"})`);
      }
      throw new StoreConflictError(`blob write conflicted ${maxAttempts} times`);
    },
  };
}
