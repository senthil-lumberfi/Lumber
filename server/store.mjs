/* In-memory key/value store with expiry. Local development only (`npm run dev` /
   `npm start`): data is lost on restart (pending codes become invalid, which fails
   safe). The Vercel deployment uses Upstash Redis (api/_store-kv.js) instead and
   never falls back to this store.

   Store contract used by the service:
     update(key, fn) -> atomic read-modify-write.
       fn(current | null) returns { result, write?: { value, ttlMs } }.
       If `write` is present it is stored; `result` is returned to the caller.
       fn may run more than once (the Redis store retries on conflict), so it must
       have no side effects. */
export function createMemoryStore(now = Date.now) {
  const map = new Map();
  const locks = new Map();

  const sweep = setInterval(() => {
    const t = now();
    for (const [k, v] of map) if (v.until <= t) map.delete(k);
  }, 60_000);
  sweep.unref?.();

  function read(key) {
    const e = map.get(key);
    if (!e) return null;
    if (e.until <= now()) { map.delete(key); return null; }
    return structuredClone(e.value);
  }

  // Per-key mutex: serialises read-modify-write so parallel requests in this
  // process can't double-spend attempts or bypass the cooldown.
  async function withLock(key, fn) {
    const prev = locks.get(key) || Promise.resolve();
    let release;
    const mine = new Promise(r => (release = r));
    const chain = prev.then(() => mine);
    locks.set(key, chain);
    await prev;
    try { return await fn(); } finally {
      release();
      if (locks.get(key) === chain) locks.delete(key);
    }
  }

  return {
    async get(key) {
      return read(key);
    },
    async set(key, value, ttlMs) {
      map.set(key, { value: structuredClone(value), until: now() + ttlMs });
    },
    async delete(key) {
      map.delete(key);
    },
    async update(key, fn) {
      return withLock(key, async () => {
        const out = await fn(read(key));
        if (out.write) map.set(key, { value: structuredClone(out.write.value), until: now() + out.write.ttlMs });
        return out.result;
      });
    },
    close() { clearInterval(sweep); },
  };
}
