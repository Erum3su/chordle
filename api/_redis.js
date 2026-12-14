// Shared Upstash REST helper (files starting with "_" are not routes on Vercel).
// Vercel's Upstash integration injects KV_REST_API_URL / KV_REST_API_TOKEN or UPSTASH_REDIS_REST_URL / _TOKEN,
// sometimes with a custom prefix (e.g. STORAGE_KV_REST_API_URL). When a database is replaced, the old
// variables can linger next to the new ones, so every pair found is tried and the first that answers is kept.
function candidates() {
  const out = [], seen = new Set();
  for (const [k, url] of Object.entries(process.env)) {
    const m = /^(.*)(KV_REST_API_URL|UPSTASH_REDIS_REST_URL)$/.exec(k);
    if (!m || !url || seen.has(url)) continue;
    const token = process.env[m[1] + m[2].replace(/URL$/, 'TOKEN')];
    if (!token) continue;
    seen.add(url);
    out.push({ name: k, url, token });
  }
  // unprefixed names first, as before
  return out.sort((a, b) => (/^(KV|UPSTASH)_/.test(b.name) ? 1 : 0) - (/^(KV|UPSTASH)_/.test(a.name) ? 1 : 0));
}
let working = null;
async function call(c, cmds) {
  const r = await fetch(c.url + '/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + c.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds),
  });
  if (!r.ok) throw new Error('redis ' + r.status);
  return (await r.json()).map(x => x.result);
}
async function redis(cmds) {
  if (working) { try { return await call(working, cmds); } catch (e) { working = null; } }
  let last;
  for (const c of candidates()) {
    try { const out = await call(c, cmds); working = c; return out; } catch (e) { last = e; }
  }
  throw last || new Error('redis not configured');
}
const hasRedis = () => candidates().length > 0;
// For /api/room?ping: which variable names exist and whether one of them answers (no values are shown).
async function diagnose() {
  const names = candidates().map(c => c.name);
  try { await redis([['PING']]); return { names, ok: true, using: working && working.name }; }
  catch (e) { return { names, ok: false, error: String(e.message || e).slice(0, 80) }; }
}
module.exports = { redis, hasRedis, diagnose };
