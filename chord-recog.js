// In-browser chord recognition for "听歌猜和弦" (no dependencies).
//   ChordRecog.recognize(audioBuffer) → Promise<{key, mode, chords:[[startSec, endSec, 'C:maj'|'A:min'|'N'], ...]}>
// Method: mono 11025 Hz → 4096-point FFT frames → 12-bin chroma (plus a bass chroma) → match against the 24
// major/minor triads → Viterbi smoothing so chords don't flicker → key from the whole song's chroma
// (Krumhansl–Schmuckler). A minor key is reported as its relative major, because pop progressions are
// usually written that way (vi–IV–I–V rather than i–VI–III–VII).
// This is a plain template matcher: expect roughly 60–75 % of frames right on pop songs. The host checks
// and fixes the answer before a round starts.
(() => {
  const SR = 11025, N = 4096, HOP = 2048;
  const NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  const KEYS_OUT = ['C','Db','D','Eb','E','F','F#','G','Ab','A','Bb','B'];

  async function toMono11k(buf){
    const len = Math.ceil(buf.duration * SR);
    const ctx = new OfflineAudioContext(1, len, SR);
    const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination); src.start();
    return (await ctx.startRendering()).getChannelData(0);
  }
  // in-place radix-2 FFT
  function fft(re, im){
    const n = re.length;
    for(let i = 1, j = 0; i < n; i++){
      let bit = n >> 1; for(; j & bit; bit >>= 1) j ^= bit; j ^= bit;
      if(i < j){ let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for(let len = 2; len <= n; len <<= 1){
      const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
      for(let i = 0; i < n; i += len){
        let cr = 1, ci = 0;
        for(let k = 0; k < len / 2; k++){
          const p = i + k, q = p + len / 2;
          const tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
          re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
          const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
        }
      }
    }
  }
  // per-frame chroma (55–1760 Hz) and bass chroma (40–260 Hz)
  function chromagram(x){
    const win = new Float32Array(N); for(let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    const binPc = new Int8Array(N / 2), binW = new Float32Array(N / 2), bassW = new Float32Array(N / 2);
    for(let k = 1; k < N / 2; k++){
      const f = k * SR / N, midi = 69 + 12 * Math.log2(f / 440);
      binPc[k] = ((Math.round(midi) % 12) + 12) % 12;
      // fold only bins close to an equal-tempered pitch; soft weight by distance from it
      const off = Math.abs(midi - Math.round(midi));
      const w = off < 0.4 ? Math.cos(off / 0.4 * Math.PI / 2) ** 2 : 0;
      binW[k] = f >= 55 && f <= 1760 ? w : 0;
      bassW[k] = f >= 40 && f <= 260 ? w : 0;
    }
    const frames = [], re = new Float32Array(N), im = new Float32Array(N);
    for(let s = 0; s + N <= x.length; s += HOP){
      let energy = 0;
      for(let i = 0; i < N; i++){ const v = x[s + i]; re[i] = v * win[i]; im[i] = 0; energy += v * v; }
      fft(re, im);
      const c = new Float32Array(12), b = new Float32Array(12);
      for(let k = 1; k < N / 2; k++){
        if(!binW[k] && !bassW[k]) continue;
        const m = Math.log1p(100 * Math.sqrt(re[k] * re[k] + im[k] * im[k]));
        c[binPc[k]] += m * binW[k]; b[binPc[k]] += m * bassW[k];
      }
      frames.push({c, b, e:Math.sqrt(energy / N)});
    }
    return frames;
  }
  const norm = v => { let s = 0; for(const x of v) s += x * x; s = Math.sqrt(s) || 1; return v.map(x => x / s); };
  // 24 triads: index r for C..B major, 12 + r for minor
  const TEMPL = [];
  for(let q = 0; q < 2; q++) for(let r = 0; r < 12; r++){
    const t = new Float32Array(12); t[r] = 1; t[(r + (q ? 3 : 4)) % 12] = 1; t[(r + 7) % 12] = 1;
    TEMPL.push(norm(t));
  }
  const MAJ = [6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88], MIN = [6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17];
  function corr(a, b){ const n = a.length; let ma = 0, mb = 0; for(let i = 0; i < n; i++){ ma += a[i]; mb += b[i]; } ma /= n; mb /= n;
    let s = 0, sa = 0, sb = 0; for(let i = 0; i < n; i++){ s += (a[i] - ma) * (b[i] - mb); sa += (a[i] - ma) ** 2; sb += (b[i] - mb) ** 2; } return s / Math.sqrt(sa * sb || 1); }
  function detectKey(frames){
    const sum = new Float32Array(12); frames.forEach(f => f.c.forEach((v, i) => sum[i] += v));
    let best = {r:0, minor:false, s:-2};
    for(let r = 0; r < 12; r++){
      const rot = i => sum[(i + r) % 12], v = Array.from({length:12}, (_, i) => rot(i));
      const sM = corr(v, MAJ), sm = corr(v, MIN);
      if(sM > best.s) best = {r, minor:false, s:sM};
      if(sm > best.s) best = {r, minor:true, s:sm};
    }
    return best;
  }
  // states 0..23 triads, 24 = no chord
  function viterbi(frames, switchCost){
    const S = 25, T = frames.length, eMax = Math.max(1e-9, ...frames.map(f => f.e));
    const score = frames.map(f => {
      const c = norm(f.c), bm = Math.max(1e-9, ...f.b), out = new Float32Array(S);
      for(let s = 0; s < 24; s++){ let d = 0; for(let i = 0; i < 12; i++) d += c[i] * TEMPL[s][i]; out[s] = d + 0.15 * f.b[s % 12] / bm; }
      out[24] = f.e / eMax < 0.03 ? 1.2 : 0.2;
      return out;
    });
    let prev = Float32Array.from(score[0] || []); const back = [];
    for(let t = 1; t < T; t++){
      let bi = 0; for(let s = 1; s < S; s++) if(prev[s] > prev[bi]) bi = s;
      const cur = new Float32Array(S), bk = new Uint8Array(S);
      for(let s = 0; s < S; s++){
        const stay = prev[s], jump = prev[bi] - switchCost;
        if(stay >= jump){ cur[s] = stay + score[t][s]; bk[s] = s; } else { cur[s] = jump + score[t][s]; bk[s] = bi; }
      }
      back.push(bk); prev = cur;
    }
    let s = 0; for(let i = 1; i < S; i++) if(prev[i] > prev[s]) s = i;
    const path = new Array(T); path[T - 1] = s;
    for(let t = T - 1; t > 0; t--){ s = back[t - 1][s]; path[t - 1] = s; }
    return path;
  }
  async function recognize(buf, opts = {}){
    const x = await toMono11k(buf);
    const frames = chromagram(x);
    if(!frames.length) return {key:'C', mode:'major', chords:[]};
    const path = viterbi(frames, opts.switchCost ?? 1.6);
    const dt = HOP / SR, off = N / 2 / SR, chords = [];
    path.forEach((s, t) => {
      const lab = s === 24 ? 'N' : NAMES[s % 12] + (s < 12 ? ':maj' : ':min');
      const a = Math.max(0, t * dt + off - dt / 2), b = a + dt, last = chords[chords.length - 1];
      if(last && last[2] === lab) last[1] = +b.toFixed(2); else chords.push([+a.toFixed(2), +b.toFixed(2), lab]);
    });
    const k = detectKey(frames);
    const tonic = k.minor ? (k.r + 3) % 12 : k.r;   // minor → relative major
    return {key:KEYS_OUT[tonic], mode:'major', detected:{tonic:KEYS_OUT[k.r], minor:k.minor}, chords};
  }
  window.ChordRecog = {recognize, _internal:{chromagram, viterbi, detectKey, toMono11k}};
})();
