/* In-memory key/value store with expiry. Local development only: data is lost on
   restart (pending codes become invalid, which fails safe). A deployed version
   must swap this for a shared store such as Netlify Blobs or Redis. */
export function createMemoryStore(now = Date.now) {
  const map = new Map();

  const sweep = setInterval(() => {
    const t = now();
    for (const [k, v] of map) if (v.until <= t) map.delete(k);
  }, 60_000);
  sweep.unref?.();

  return {
    async get(key) {
      const e = map.get(key);
      if (!e) return null;
      if (e.until <= now()) { map.delete(key); return null; }
      return structuredClone(e.value);
    },
    async set(key, value, ttlMs) {
      map.set(key, { value: structuredClone(value), until: now() + ttlMs });
    },
    async delete(key) {
      map.delete(key);
    },
    close() { clearInterval(sweep); },
  };
}
