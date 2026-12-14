# Chordle

听一个钢琴和弦，在琴键上找出它。可以单人玩，也可以开房间和朋友对战。

## 文件

- `index.html`：游戏页面（钢琴采样已内嵌）
- `rhythm.html`：节奏训练，看节奏谱跟着节拍器按出来（主页“模式”栏里有入口）
- `piano.html`：弹钢琴，自由弹奏（触屏、电脑键盘、MIDI 键盘都行，可开关延音），主页“模式”栏里有入口
- `songs.html`：听歌猜和弦，房主搜 B 站的歌、选一段，大家听同一段猜和弦级数，最先答对的人加分（主页“模式”栏里有入口）
- `chord-recog.js`：浏览器里的和弦识别，用 Essentia.js（WebAssembly，`vendor/essentia/`，AGPL-3.0 许可）的 HPCP + ChordsDetection + KeyExtractor；Essentia 加载失败时退回内置的简易模板匹配
- `data/songs.json`：听歌猜和弦的预置题库
- `api/audio.js`：查 B 站音轨的 CDN 地址（`&urls=1`），页面优先直接从 B 站读音频；读不到时由这里转发（`/api/audio?bvid=BV…&page=1`）。音频只在内存里过一遍，不落盘、不缓存；只处理 15 分钟以内的视频
- `api/bili.js`：B 站搜索和视频信息转发（`/api/bili?q=…`、`/api/bili?bvid=…`）
- `api/chords.js`：扒和弦结果的缓存和房间里存下的题库（需要 Redis）
- `room-client.js`：对战模式的联机代码，大约每秒向服务器同步一次各自的进度
- `api/room.js`：Vercel 函数，用 Redis 保存每个房间里玩家的状态

## 部署到 Vercel

1. 在 Vercel 点 **Add New → Project**，导入这个 GitHub 仓库。Framework Preset 选 **Other**，其余保持默认，点 Deploy。
2. 部署好后，打开项目的 **Storage** 标签，选 **Create Database → Upstash for Redis**（免费档就够），创建后连接到这个项目。
3. 回到 **Deployments**，对最新一次部署点 **Redeploy**，让新加的环境变量生效。

没有 Redis 时单人模式照常可玩，对战区会提示“联机服务还没配置好”。

接口会读取 `KV_REST_API_URL` / `KV_REST_API_TOKEN`，或 `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`（也认带前缀的，如 `STORAGE_KV_REST_API_URL`），有多组时用第一组能连上的。打开 `/api/room?ping=redis` 可以看到找到了哪些变量名、连没连上（不显示具体值）。

## 听歌猜和弦的题库格式

`data/songs.json` 里每一项：

```json
{"id": "唯一 id", "title": "歌名", "artist": "歌手", "bvid": "BV1xxxxxxxxx", "page": 1,
 "start": 98, "end": 112, "key": "G", "mode": "major",
 "progression": ["IV", "V", "iii", "vi"], "accept": [["IV", "V", "iii", "vi"]],
 "difficulty": 1, "verified": false, "source": "placeholder"}
```

- `start` / `end`：片段的起止秒数（B 站播放器用 `t=` 从 `start` 开始放，到 `end` 由页面卸载播放器停下）
- `progression`：片段里的和弦级数，按调 `key` 算；小调歌也按关系大调写（vi–IV–I–V）
- `accept`：另外也算对的写法，可以不填
- `bvid` 为空的项不会出题

播放器标题会剧透歌名，页面用一层唱片图案盖住播放器；中间区域的点击会穿过去（自动播放被拦时可以点它开始播放），顶部标题栏和底部进度条的点击被挡住。

## 致谢

钢琴采样来自 [tonejs-instruments](https://github.com/nbrosowsky/tonejs-instruments)（MIT 许可）。
