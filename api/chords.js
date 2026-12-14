// Chord transcription cache for the "听歌猜和弦" mode, with a cache so each song is transcribed only once.
//
//   POST /api/chords {bvid, page}
//     → {bvid, page, key, mode, chords:[[startSec, endSec, label], ...], cached}
//     Labels use the common "C:maj" / "A:min" / "N" style (plain "Am", "C7" also work on the page).
//     The work itself is done by an external recognizer at RECOGNIZER_URL (see README, "识别服务"):
//     this function only forwards {bvid, page, cid} to it and caches the answer in Redis.
//     Without RECOGNIZER_URL a cache miss answers 501 {error:'no_recognizer'}: the page then fetches /api/audio,
//     works the chords out itself with chord-recog.js and offers them back with {cache:{bvid, page, key, mode, chords}}.
//
//   POST /api/chords {save:{bvid, page, start, end, key, mode, progression, title, artist}}
//     → stores a clip the host has checked, so it can be replayed later as a ready-made question.
//   GET  /api/chords?bank=1  → {songs:[...saved clips]} in the same shape as data/songs.json.
const { redis, hasRedis } = require('./_redis');
const BV_RE = /^BV[0-9A-Za-z]{10}$/;
const RN_RE = /^[b#]?(I|II|III|IV|V|VI|VII|i|ii|iii|iv|v|vi|vii)(°|\+)?[0-9a-z]{0,6}$/;
const KEY_RE = /^[A-G](b|#)?$/;
const CHORDS_TTL_S = 90 * 24 * 3600;
const BANK = 'chordle:bank';
const BANK_MAX = 2000;

// Results for one clip (the page analyses only the chosen stretch) are cached under its whole seconds.
const clipKey = o => (Number(o.end) > Number(o.start) && Number(o.start) >= 0) ? `:${Math.round(o.start)}-${Math.round(o.end)}` : '';
// Results are kept apart by engine generation: v2 = beat-level Essentia (chord-recog.js), v3 = Chord-CNN-LSTM service.
const verKey = o => Number(o.v) === 2 ? ':v2' : Number(o.v) === 3 ? ':v3' : '';
const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f]/g, '').slice(0, n);

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') {
      if (!hasRedis()) return res.json({ songs: [] });
      const [all] = await redis([['HVALS', BANK]]);
      return res.json({ songs: (all || []).map(v => { try { return JSON.parse(v); } catch (e) { return null; } }).filter(Boolean) });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
    body = body || {};

    if (body.save) {
      const s = body.save;
      const start = Number(s.start), end = Number(s.end), page = Math.max(1, Number(s.page) || 1);
      if (!BV_RE.test(s.bvid) || !(start >= 0) || !(end > start) || end - start > 900 || !KEY_RE.test(s.key) ||
          !Array.isArray(s.progression) || !s.progression.length || s.progression.length > 16 || !s.progression.every(x => RN_RE.test(x)))
        return res.status(400).json({ error: 'bad_request' });
      if (!hasRedis()) return res.status(503).json({ error: 'not_configured' });
      const id = `${s.bvid}-p${page}-${Math.round(start)}-${Math.round(end)}`;
      const song = { id, title: clean(s.title, 80), artist: clean(s.artist, 40), bvid: s.bvid, page, start, end, key: s.key,
        mode: s.mode === 'minor' ? 'minor' : 'major', progression: s.progression, accept: [], verified: true, source: 'room' };
      // optional: the whole song's chords for the strip (cell start times in tenths of a second, numerals)
      if (Array.isArray(s.cells) && Array.isArray(s.cellRn) && s.cells.length === s.cellRn.length && s.cells.length <= 200 &&
          s.cells.every(x => Number.isInteger(x) && x >= 0 && x <= 9000) && s.cellRn.every(x => RN_RE.test(x))) {
        song.cells = s.cells; song.cellRn = s.cellRn;
      }
      const [n] = await redis([['HLEN', BANK]]);
      if (n >= BANK_MAX) return res.status(507).json({ error: 'bank_full' });
      await redis([['HSET', BANK, id, JSON.stringify(song)]]);
      return res.json({ ok: true, song });
    }

    // A page that worked the chords out itself (chord-recog.js) offers them for the cache. First one wins.
    if (body.cache) {
      const c = body.cache, page = Math.max(1, Number(c.page) || 1), span = clipKey(c);
      if (!BV_RE.test(c.bvid) || !Array.isArray(c.chords) || !c.chords.length || c.chords.length > 5000) return res.status(400).json({ error: 'bad_request' });
      if (!hasRedis()) return res.status(503).json({ error: 'not_configured' });
      const chords = c.chords.filter(x => Array.isArray(x) && x.length >= 3 && Number(x[1]) > Number(x[0])).map(x => [Number(x[0]), Number(x[1]), clean(x[2], 16)]);
      const result = { bvid: c.bvid, page, key: KEY_RE.test(c.key) ? c.key : null, mode: c.mode === 'minor' ? 'minor' : 'major', chords, by: /^(essentia2?|cnn-lstm)$/.test(c.engine) ? c.engine : 'browser' };
      if (span) Object.assign(result, { start: Number(c.start), end: Number(c.end) });
      await redis([['SET', `chordle:chords:${c.bvid}:${page}${verKey(c)}${span}`, JSON.stringify(result), 'EX', CHORDS_TTL_S, 'NX']]);
      return res.json({ ok: true });
    }

    const page = Math.max(1, Number(body.page) || 1);
    if (!BV_RE.test(body.bvid)) return res.status(400).json({ error: 'bad_bvid' });
    const ck = `chordle:chords:${body.bvid}:${page}${verKey(body)}${clipKey(body)}`;
    if (hasRedis()) {
      const [hit] = await redis([['GET', ck]]);
      if (hit) { try { return res.json({ ...JSON.parse(hit), cached: true }); } catch (e) {} }
    }
    const R = process.env.RECOGNIZER_URL;
    if (!R) return res.status(501).json({ error: 'no_recognizer' });
    const ctl = new AbortController(), kill = setTimeout(() => ctl.abort(), 55000);
    let out;
    try {
      const r = await fetch(R, {
        method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', ...(process.env.RECOGNIZER_TOKEN ? { Authorization: 'Bearer ' + process.env.RECOGNIZER_TOKEN } : {}) },
        body: JSON.stringify({ bvid: body.bvid, page, cid: Number(body.cid) || undefined }),
      });
      if (!r.ok) return res.status(502).json({ error: 'recognizer', status: r.status });
      out = await r.json();
    } finally { clearTimeout(kill); }
    const chords = (Array.isArray(out && out.chords) ? out.chords : [])
      .filter(c => Array.isArray(c) && c.length >= 3 && Number(c[1]) > Number(c[0]))
      .slice(0, 5000).map(c => [Number(c[0]), Number(c[1]), clean(c[2], 16)]);
    const result = { bvid: body.bvid, page, key: KEY_RE.test(out && out.key) ? out.key : null, mode: out && out.mode === 'minor' ? 'minor' : 'major', chords };
    if (hasRedis() && chords.length) await redis([['SET', ck, JSON.stringify(result), 'EX', CHORDS_TTL_S]]);
    res.json({ ...result, cached: false });
  } catch (e) {
    res.status(502).json({ error: 'upstream', detail: String(e && e.message || e).slice(0, 120) });
  }
};
module.exports.config = { maxDuration: 60 };
