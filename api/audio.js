// Forwards a Bilibili video's audio track so the page can decode it and work out the chords.
// Browsers can't fetch it directly: the CDN wants a bilibili.com Referer and sends no CORS headers.
//
//   GET /api/audio?bvid=BV1xxxxxxxxx[&page=2]   → the audio track (audio/mp4, AAC), lowest bitrate Bilibili offers
//   GET /api/audio?bvid=...&info=1              → {bvid, page, cid, title, duration, bandwidth, codecs} without the audio
//   GET /api/audio?bvid=...&urls=1              → the same plus {urls, segment}: Bilibili's own CDN addresses for the
//     track and the byte ranges of its DASH init section and segment index, so the page can read just one clip.
//     Add &video=1 to also get {video:{urls, codecs, width, height}}: the smallest H.264 picture stream (≤ 480p).
//     The page tries these first and reads the audio straight from Bilibili (some mirrors allow that);
//     streaming through this function is only the fallback.
// Nothing is written to disk or cached here: the audio passes through in memory, and responses are no-store.
//
// Only videos up to MAX_SECONDS long are served, to keep this a song lookup and not a general download proxy.
// No npm dependencies.
const { Readable } = require('stream');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const BV_RE = /^BV[0-9A-Za-z]{10}$/;
const MAX_SECONDS = 15 * 60;
const HEADERS = { 'User-Agent': UA, Referer: 'https://www.bilibili.com/', Origin: 'https://www.bilibili.com' };
let buvid = '', buvidAt = 0;

async function cookie() {
  if (buvid && Date.now() - buvidAt < 6 * 3600e3) return 'buvid3=' + buvid;
  try {
    const j = await (await fetch('https://api.bilibili.com/x/frontend/finger/spi', { headers: { 'User-Agent': UA } })).json();
    if (j && j.data && j.data.b_3) { buvid = j.data.b_3; buvidAt = Date.now(); }
  } catch (e) {}
  return buvid ? 'buvid3=' + buvid : '';
}
async function api(url) {
  const r = await fetch(url, { headers: { ...HEADERS, Cookie: await cookie() } });
  const j = await r.json();
  if (!j || j.code !== 0) { const e = new Error('bili'); e.code = j && j.code; throw e; }
  return j.data;
}

module.exports = async (req, res) => {
  const q = req.query || {};
  const bvid = String(q.bvid || ''), page = Math.max(1, Number(q.page) || 1);
  if (!BV_RE.test(bvid)) return res.status(400).json({ error: 'bad_bvid' });
  let info, track, video = null;
  try {
    const v = await api('https://api.bilibili.com/x/web-interface/view?bvid=' + bvid);
    const p = (v.pages || []).find(x => x.page === page);
    if (!p) return res.status(404).json({ error: 'no_page' });
    if (p.duration > MAX_SECONDS) return res.status(413).json({ error: 'too_long', duration: p.duration, max: MAX_SECONDS });
    const d = await api(`https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${p.cid}&fnval=16&fnver=0&fourk=0`);
    const audio = ((d.dash && d.dash.audio) || []).slice().sort((a, b) => a.bandwidth - b.bandwidth);
    if (!audio.length) return res.status(404).json({ error: 'no_audio' });
    track = audio[0];
    // &video=1: also the smallest H.264 picture stream (most widely playable), for the chord viewer page
    if (q.video !== undefined) {
      const vs = ((d.dash && d.dash.video) || []).filter(x => /^avc1/.test(x.codecs) && (x.height || 0) <= 480).sort((a, b) => a.bandwidth - b.bandwidth);
      const t = vs[0];
      if (t) video = { codecs: t.codecs, width: t.width, height: t.height, bandwidth: t.bandwidth,
        urls: [t.baseUrl || t.base_url, ...(t.backupUrl || t.backup_url || [])].filter(Boolean) };
    }
    info = { bvid, page, cid: p.cid, title: v.title, duration: p.duration, bandwidth: track.bandwidth, codecs: track.codecs };
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(502).json({ error: 'upstream', code: e.code });
  }
  // The signed CDN URL comes with backups on other hosts.
  const urls = [track.baseUrl || track.base_url, ...(track.backupUrl || track.backup_url || [])].filter(Boolean);
  res.setHeader('Cache-Control', 'no-store');
  if (q.info !== undefined) return res.json(info);
  // DASH index: byte range of the init section and of the segment index (sidx), so the page can read just a clip
  const sb = track.segment_base || track.SegmentBase || {};
  const segment = { init: sb.initialization || sb.Initialization || null, index: sb.index_range || sb.indexRange || null };
  if (q.urls !== undefined) return res.json({ ...info, urls, segment, ...(video ? { video } : {}) });

  const tried = [];
  for (const u of urls) {
    let r;
    // The CDN refuses plain or open-ended requests but serves a bounded byte range.
    try { r = await fetch(u, { headers: { ...HEADERS, Range: 'bytes=0-' + (64 * 1024 * 1024 - 1) } }); } catch (e) { tried.push(new URL(u).host + ' ' + (e.cause && e.cause.code || e.message)); continue; }
    if (!(r.status === 200 || r.status === 206) || !r.body) { tried.push(new URL(u).host + ' ' + r.status); continue; }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'audio/mp4');
    if (r.headers.get('content-length')) res.setHeader('Content-Length', r.headers.get('content-length'));
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('X-Audio-Codecs', String(track.codecs || ''));
    Readable.fromWeb(r.body).pipe(res);
    return;
  }
  res.status(502).json({ error: 'cdn', tried });
};
module.exports.config = { maxDuration: 60 };
