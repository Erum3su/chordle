// Bilibili lookups for the "听歌猜和弦" mode. The browser can't call api.bilibili.com itself (CORS and
// risk control), so this function forwards two read-only requests:
//   GET /api/bili?q=晴天            → search videos: [{bvid, title, author, duration, pic}]
//   GET /api/bili?bvid=BV1xx...     → one video: {bvid, title, author, duration, pages:[{page, cid, part, duration}]}
// No npm dependencies. A buvid3 cookie (from Bilibili's own fingerprint endpoint) is attached because
// anonymous requests without one are often refused with code -412.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const BV_RE = /^BV[0-9A-Za-z]{10}$/;
let buvid = '', buvidAt = 0;

async function cookie() {
  if (buvid && Date.now() - buvidAt < 6 * 3600e3) return 'buvid3=' + buvid;
  try {
    const r = await fetch('https://api.bilibili.com/x/frontend/finger/spi', { headers: { 'User-Agent': UA } });
    const j = await r.json();
    if (j && j.data && j.data.b_3) { buvid = j.data.b_3; buvidAt = Date.now(); }
  } catch (e) {}
  return buvid ? 'buvid3=' + buvid : '';
}
async function bili(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/', Cookie: await cookie() } });
  const j = await r.json();
  if (!j || j.code !== 0) throw new Error('bili ' + (j && j.code));
  return j.data;
}
const strip = s => String(s || '').replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'");
// "4:29" or "1:02:03" → seconds
const secs = d => typeof d === 'number' ? d : String(d || '').split(':').reduce((a, x) => a * 60 + (Number(x) || 0), 0);
const https = u => String(u || '').replace(/^\/\//, 'https://').replace(/^http:/, 'https:');

module.exports = async (req, res) => {
  const q = (req.query || {});
  try {
    if (q.bvid) {
      if (!BV_RE.test(q.bvid)) return res.status(400).json({ error: 'bad_bvid' });
      const d = await bili('https://api.bilibili.com/x/web-interface/view?bvid=' + q.bvid);
      res.setHeader('Cache-Control', 's-maxage=86400');
      return res.json({
        bvid: d.bvid, title: d.title, author: d.owner && d.owner.name, duration: d.duration, pic: https(d.pic),
        pages: (d.pages || []).map(p => ({ page: p.page, cid: p.cid, part: p.part, duration: p.duration })),
      });
    }
    const kw = String(q.q || '').trim().slice(0, 60);
    if (!kw) return res.status(400).json({ error: 'no_query' });
    const page = Math.max(1, Math.min(5, Number(q.page) || 1));
    const d = await bili('https://api.bilibili.com/x/web-interface/search/type?search_type=video&page=' + page + '&keyword=' + encodeURIComponent(kw));
    res.setHeader('Cache-Control', 's-maxage=600');
    res.json({
      results: (d.result || []).filter(v => BV_RE.test(v.bvid)).map(v => ({
        bvid: v.bvid, title: strip(v.title), author: v.author, duration: secs(v.duration), pic: https(v.pic),
      })),
    });
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: 'upstream' });
  }
};
