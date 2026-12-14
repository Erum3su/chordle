// Local server: the static site plus the /api functions, no Vercel needed.
//   node scripts/dev.js [port]      (Node 18+)
// Then e.g. http://localhost:3000/api/audio?bvid=BV1BZbSzZEGT saves as the song's audio track.
// /api/room and the chord cache need the same Redis variables as on Vercel; the rest works without them.
const http = require('http'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), port = Number(process.argv[2]) || 3000;
const TYPES = {'.html':'text/html; charset=utf-8', '.js':'text/javascript', '.json':'application/json', '.svg':'image/svg+xml', '.png':'image/png', '.mp3':'audio/mpeg', '.css':'text/css', '.wasm':'application/wasm'};
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  res.status = c => { res.statusCode = c; return res; };
  res.json = o => { if(!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
  const m = /^\/api\/([a-z]+)$/.exec(u.pathname);
  if (m && fs.existsSync(path.join(root, 'api', m[1] + '.js'))) {
    req.query = Object.fromEntries(u.searchParams);
    let body = ''; for await (const c of req) body += c;
    req.body = body;
    try { await require(path.join(root, 'api', m[1] + '.js'))(req, res); } catch (e) { console.error(e); if (!res.headersSent) res.status(500).json({ error: 'crash' }); }
    return;
  }
  let file = path.normalize(path.join(root, decodeURIComponent(u.pathname)));
  if (!file.startsWith(root)) { res.statusCode = 403; return res.end(); }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  fs.readFile(file, (err, data) => {
    if (err) { res.statusCode = 404; return res.end('not found'); }
    res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
    res.end(data);
  });
}).listen(port, () => console.log(`Chordle on http://localhost:${port}`));
