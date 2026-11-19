/* Upstash Redis store adapter for Vercel serverless functions.
   Implements the same update() contract as server/store.mjs so server/service.mjs
   works without modification.

   Requires env vars set by the Upstash Redis Vercel integration:
     KV_REST_API_URL, KV_REST_API_TOKEN

   automaticDeserialization is disabled so we control JSON encoding and the Lua
   CAS script can compare raw strings reliably.

   Optimistic CAS: read raw string, run fn, write back only if the key still holds
   that exact raw string (Lua atomic check+set). fn must be pure — may run >1 time. */
import { Redis } from "@upstash/redis";

/* Connection settings. The Vercel Marketplace Upstash integration sets KV_REST_API_*;
   a database connected from the Upstash console sets UPSTASH_REDIS_REST_*. */
export function kvSettings(env = process.env) {
  return {
    url: env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || "",
    token: env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || "",
  };
}

/* Problem names only, never values. */
export function kvProblems(env = process.env) {
  const { url, token } = kvSettings(env);
  const p = [];
  if (!/^https:\/\/\S+$/i.test(url)) p.push("KV_REST_API_URL (or UPSTASH_REDIS_REST_URL) missing or not an https URL: connect Upstash Redis to this Vercel project");
  if (!token) p.push("KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_TOKEN) missing: connect Upstash Redis to this Vercel project");
  return p;
}

let _redis = null;
function getRedis() {
  if (!_redis) {
    const { url, token } = kvSettings();
    _redis = new Redis({ url, token, automaticDeserialization: false });
  }
  return _redis;
}

// Atomic: set key=newVal with TTL only if key currently holds oldVal.
// Absent key is represented as the empty string sentinel.
const ABSENT = "\x00absent\x00";
const CAS_SCRIPT = `
local cur = redis.call('GET', KEYS[1])
if cur == false then cur = ARGV[3] end
if cur == ARGV[1] then
  redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[4]))
  return 1
end
return 0`;

export function createKvStore({ redis: injected } = {}) {
  return {
    async update(key, fn) {
      const redis = injected || getRedis();
      for (let attempt = 0; attempt < 5; attempt++) {
        const raw = await redis.get(key); // string | null (no auto-parse)
        const current = raw ? JSON.parse(raw) : null;

        const out = await fn(current);
        if (!out.write) return out.result;

        const { value, ttlMs } = out.write;
        const ttlSec = Math.max(1, Math.ceil(ttlMs / 1000));
        const newRaw = JSON.stringify(value);
        // oldRaw: what we read (absent = ABSENT sentinel for Lua comparison)
        const oldRaw = raw ?? ABSENT;

        const swapped = await redis.eval(
          CAS_SCRIPT,
          [key],
          [oldRaw, newRaw, ABSENT, String(ttlSec)]
        );

        if (swapped === 1 || swapped === "1") return out.result;
        // Conflict — another invocation changed the key; retry with fresh read.
      }
      throw new Error("KV store: too many CAS retries");
    },
  };
}
