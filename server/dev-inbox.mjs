/* Local test inbox (EMAIL_PROVIDER=inbox, `npm run dev` only).
   OTP emails are kept in server memory and shown at /dev-inbox instead of being
   sent. Nothing is printed to the terminal or written to disk. Messages are
   dropped after 1 hour, when more than `max` are held, or on server restart. */

export function createDevInbox({ max = 50, ttlMs = 60 * 60 * 1000, now = Date.now } = {}) {
  const items = [];
  let seq = 0;
  const prune = () => {
    const t = now();
    while (items.length && (items.length > max || t - items[0].at > ttlMs)) items.shift();
  };
  return {
    add(msg) {
      items.push({ id: ++seq, at: now(), to: msg.to, from: msg.from, subject: msg.subject, text: msg.text });
      prune();
    },
    list() {
      prune();
      return items.slice().reverse(); // newest first
    },
  };
}

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function renderInboxPage(items) {
  const rows = items.length
    ? items.map(m => `<article>
  <div class="meta"><b>To:</b> ${esc(m.to)} &nbsp; <b>From:</b> ${esc(m.from)} &nbsp; <time>${esc(new Date(m.at).toLocaleString())}</time></div>
  <div class="subj">${esc(m.subject)}</div>
  <pre>${esc(m.text)}</pre>
</article>`).join("\n")
    : `<p class="empty">No messages yet. Request a code on the sign-in page; it appears here.</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="5">
<title>Local test inbox · Partner Hub Auth</title>
<style>
body{margin:0;background:#F9FAFB;color:#101828;font:14px/1.5 Inter,-apple-system,Segoe UI,Arial,sans-serif}
main{max-width:720px;margin:0 auto;padding:24px 16px}
h1{font-size:20px;margin:0 0 4px}.note{color:#475467;margin:0 0 20px}
article{background:#fff;border:1px solid #D0D5DD;border-radius:10px;padding:14px 16px;margin-bottom:12px}
.meta{color:#475467;font-size:13px}.subj{font-weight:600;margin:6px 0}
pre{white-space:pre-wrap;margin:0;font:13px/1.5 Menlo,Consolas,monospace;background:#F2F4F7;border-radius:6px;padding:10px}
.empty{color:#667085}
</style></head><body><main>
<h1>Local test inbox</h1>
<p class="note">Development only. These emails were <b>not sent</b>. Refreshes every 5 seconds. Cleared after 1 hour or on server restart.</p>
${rows}
</main></body></html>`;
}
