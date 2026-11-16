/* Server-side access check against the existing partner access sheet (READ ONLY).
   Mirrors isAllowed() in the original index_18 (1).html:
   - matches column A on the exact email OR "@domain"
   - column D Active: blank or yes/true/1/x/✓/active counts as active
   - an exact email row wins over a domain row for the company name (column C) */

export const EMAIL_RE = /^[^\s@'"\\]+@[^\s@'"\\]+\.[a-z]{2,}$/i;

const ACTIVE_RE = /^(y|yes|true|1|x|✓|active)$/i;

export function parseGviz(text) {
  const start = text.indexOf("(");
  const end = text.lastIndexOf(")");
  if (start < 0 || end <= start) throw new Error("unexpected sheet response");
  const data = JSON.parse(text.slice(start + 1, end));
  if (data.status === "error") throw new Error("sheet query error");
  return data;
}

export function createSheetAccessCheck(cfg, fetchImpl = fetch, { timeoutMs = 10000 } = {}) {
  return async function checkAccess(email) {
    const e = String(email).toLowerCase();
    if (!EMAIL_RE.test(e)) return { allowed: false };

    if (cfg.devAllowed.has(e)) return { allowed: true, company: cfg.devAllowed.get(e) };

    const domain = "@" + e.split("@")[1];
    // EMAIL_RE rejects quotes and backslashes, so the values can't break out of the query string.
    const tq = `select A, C, D where lower(A) = '${e}' or lower(A) = '${domain}'`;
    const url = `https://docs.google.com/spreadsheets/d/${cfg.accessSheetId}/gviz/tq?tqx=out:json&headers=1&tq=${encodeURIComponent(tq)}`;

    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error("sheet http " + res.status);
    const data = parseGviz(await res.text());

    const v = (r, i) => (r.c && r.c[i] && r.c[i].v != null ? String(r.c[i].v).trim() : "");
    const active = (data.table?.rows || []).filter(r => v(r, 2) === "" || ACTIVE_RE.test(v(r, 2)));
    if (!active.length) return { allowed: false };
    const best = active.find(r => v(r, 0).toLowerCase() === e) || active[0];
    return { allowed: true, company: v(best, 1) };
  };
}
