// In-browser chord recognition for "听歌猜和弦".
//   ChordRecog.recognize(audioBuffer) → Promise<{key, mode, engine, chords:[[startSec, endSec, 'C'|'Am'|'C:maj'|'N'], ...]}>
// Main engine: Essentia.js (WebAssembly, vendor/essentia, AGPL-3.0), loaded on first use:
//   mono 22050 Hz → frames → spectral peaks → treble and bass HPCP chroma; KeyExtractor for the key; beat tracking
//   (RhythmExtractor2013); then our own beat-level decoding: chroma averaged per beat, triad templates plus bass root
//   plus a key prior, and a Viterbi pass whose chord changes are cheap on bar lines and dear in between.
// If Essentia can't load, a small built-in template matcher (below) does the same job less accurately.
// Either way a minor key is reported as its relative major, because pop progressions are usually written
// that way (vi–IV–I–V rather than i–VI–III–VII). The host checks the answer before a round starts.
(() => {
  const ESS_SR = 22050, ESS_FRAME = 4096, ESS_HOP = 2048;
  const KEYS = ['C','Db','D','Eb','E','F','F#','G','Ab','A','Bb','B'];
  const PCS = {C:0,'C#':1,Db:1,D:2,'D#':3,Eb:3,E:4,F:5,'F#':6,Gb:6,G:7,'G#':8,Ab:8,A:9,'A#':10,Bb:10,B:11};
  const NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  let essP = null;
  function loadScript(src){
    return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
  }
  function essentia(){
    if(!essP) essP = (async () => {
      if(!window.EssentiaWASM) await loadScript('/vendor/essentia/essentia-wasm.web.js');
      if(!window.Essentia) await loadScript('/vendor/essentia/essentia.js-core.min.js');
      const wasm = await window.EssentiaWASM();
      return new window.Essentia(wasm);
    })();
    essP.catch(() => { essP = null; });
    return essP;
  }
  async function resample(buf, sr){
    const ctx = new OfflineAudioContext(1, Math.ceil(buf.duration * sr), sr);
    const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination); src.start();
    return (await ctx.startRendering()).getChannelData(0);
  }
  const tick = () => new Promise(r => setTimeout(r));   // let the page breathe during long analyses
  // Treble and bass chroma per frame (Essentia HPCP; its bin 0 is A, so rotate to C), plus frame loudness.
  async function features(e, x, onProgress){
    const frames = e.FrameGenerator(x, ESS_FRAME, ESS_HOP), n = frames.size(), out = [];
    for(let i = 0; i < n; i++){
      const fr = frames.get(i);
      const w = e.Windowing(fr, true, ESS_FRAME, 'blackmanharris62');
      const sp = e.Spectrum(w.frame, ESS_FRAME);
      const pk = e.SpectralPeaks(sp.spectrum, 0.0001, 5000, 100, 40, 'magnitude', ESS_SR);
      const h = e.HPCP(pk.frequencies, pk.magnitudes, true, 500, 8, 5000, false, 100, false, 'unitMax', 440, ESS_SR, 12, 'cosine', 1);
      const hb = e.HPCP(pk.frequencies, pk.magnitudes, false, 500, 0, 250, false, 40, false, 'none', 440, ESS_SR, 12, 'cosine', 1);
      const ht = e.vectorToArray(h.hpcp), hbt = e.vectorToArray(hb.hpcp), fa = e.vectorToArray(fr);
      let en = 0; for(let k = 0; k < fa.length; k++) en += fa[k] * fa[k];
      const c = new Float32Array(12), b = new Float32Array(12);
      for(let k = 0; k < 12; k++){ c[(k + 9) % 12] = ht[k]; b[(k + 9) % 12] = hbt[k]; }
      out.push({t:(i * ESS_HOP + ESS_FRAME / 2) / ESS_SR, c, b, e:Math.sqrt(en / fa.length)});
      [fr, w.frame, sp.spectrum, pk.frequencies, pk.magnitudes, h.hpcp, hb.hpcp].forEach(v => { try{ v.delete(); }catch(err){} });
      if(i % 100 === 99){ if(onProgress) onProgress(0.6 * i / n); await tick(); }
    }
    try{ frames.delete(); }catch(err){}
    return out;
  }
  // Beat times (Essentia's beat tracker wants 44.1 kHz). Falls back to a plain half-second grid.
  async function beats(e, buf, dur){
    try{
      const y = await resample(buf, 44100), v = e.arrayToVector(y);
      const r = e.RhythmExtractor2013(v, 208, 'degara', 40);
      const ticks = Array.from(e.vectorToArray(r.ticks)).filter(t => t >= 0 && t < dur);
      try{ v.delete(); r.ticks.delete(); r.estimates.delete(); r.bpmIntervals.delete(); }catch(err){}
      if(ticks.length > dur / 3) return {ticks, bpm:r.bpm};
    }catch(err){ console.warn('beat tracking failed', err); }
    return {ticks:Array.from({length:Math.floor(dur / 0.5)}, (_, i) => i * 0.5), bpm:120};
  }
  const vnorm = v => { let s = 0; for(const x of v) s += x * x; s = Math.sqrt(s) || 1; return v.map(x => x / s); };
  // 24 triads (0–11 major on C..B, 12–23 minor), weights favour root and fifth a little
  const TRI = [];
  for(let q = 0; q < 2; q++) for(let r = 0; r < 12; r++){
    const t = new Float32Array(12); t[r] = 1; t[(r + (q ? 3 : 4)) % 12] = 0.8; t[(r + 7) % 12] = 0.9;
    TRI.push(vnorm(t));
  }
  // How likely each chord is in a major key, by its root's distance from the tonic (pop harmony).
  const PRIOR_MAJ = {0:.10, 5:.10, 7:.10, 9:.08, 2:.04, 4:.04, 10:.0, 8:-.02, 3:-.04, 1:-.12, 6:-.12, 11:-.12};
  const PRIOR_MIN = {9:.10, 2:.08, 4:.08, 11:-.02, 5:-.06, 0:-.04, 7:-.06, 1:-.12, 3:-.12, 6:-.12, 8:-.12, 10:-.12};
  function prior(s, tonic){
    const r = (s % 12 - tonic + 12) % 12;
    return s < 12 ? PRIOR_MAJ[r] : PRIOR_MIN[r];
  }
  // Beat-level decoding: average the chroma over each beat, score the 24 triads (with the bass note and the key
  // as extra evidence), then Viterbi with a switching cost that is low on bar lines and high in between.
  function decode(F, ticks, tonic, dur){
    const edges = ticks.slice(); if(!edges.length || edges[0] > 0.05) edges.unshift(0); edges.push(dur);
    const B = [];
    let fi = 0; const eMax = Math.max(1e-9, ...F.map(f => f.e));
    for(let j = 0; j + 1 < edges.length; j++){
      const a = edges[j], z = edges[j + 1], c = new Float32Array(12), b = new Float32Array(12); let n = 0, en = 0;
      while(fi < F.length && F[fi].t < a) fi++;
      for(let k = fi; k < F.length && F[k].t < z; k++){ for(let i = 0; i < 12; i++){ c[i] += F[k].c[i]; b[i] += F[k].b[i]; } en += F[k].e; n++; }
      if(!n){ const k = Math.min(F.length - 1, fi); if(k >= 0){ c.set(F[k].c); b.set(F[k].b); en = F[k].e; n = 1; } }
      B.push({a, z, c:vnorm(c), b, e:en / Math.max(1, n) / eMax});
    }
    const S = 25, score = B.map(x => {
      const bs = x.b.reduce((p, v) => p + v, 0) || 1, out = new Float32Array(S);
      for(let s = 0; s < 24; s++){
        let d = 0; for(let i = 0; i < 12; i++) d += x.c[i] * TRI[s][i];
        const r = s % 12;
        out[s] = d + 0.35 * x.b[r] / bs + prior(s, tonic);
      }
      out[24] = x.e < 0.04 ? 2 : x.e < 0.08 ? 0.5 : -1;
      return out;
    });
    // bar phase: the beat position (mod 4) where the chroma changes most
    const nov = B.map((x, j) => j ? 1 - x.c.reduce((p, v, i) => p + v * B[j - 1].c[i], 0) : 0);
    const ph = [0, 1, 2, 3].map(p => nov.reduce((s, v, j) => s + (j % 4 === p ? v : 0), 0));
    const phase = ph.indexOf(Math.max(...ph));
    const cost = j => (j - phase) % 4 === 0 ? 0.08 : (j - phase) % 2 === 0 ? 0.3 : 0.55;
    let prev = Float32Array.from(score[0] || []); const back = [];
    for(let t = 1; t < B.length; t++){
      let bi = 0; for(let s = 1; s < S; s++) if(prev[s] > prev[bi]) bi = s;
      const cur = new Float32Array(S), bk = new Uint8Array(S), c = cost(t);
      for(let s = 0; s < S; s++){
        const stay = prev[s], jump = prev[bi] - c;
        if(stay >= jump){ cur[s] = stay + score[t][s]; bk[s] = s; } else { cur[s] = jump + score[t][s]; bk[s] = bi; }
      }
      back.push(bk); prev = cur;
    }
    if(!B.length) return [];
    let s = 0; for(let i = 1; i < S; i++) if(prev[i] > prev[s]) s = i;
    const path = new Array(B.length); path[B.length - 1] = s;
    for(let t = B.length - 1; t > 0; t--){ s = back[t - 1][s]; path[t - 1] = s; }
    const chords = [];
    path.forEach((s, t) => {
      const lab = s === 24 ? 'N' : NAMES[s % 12] + (s < 12 ? '' : 'm'), last = chords[chords.length - 1];
      if(last && last[2] === lab) last[1] = +B[t].z.toFixed(2); else chords.push([+B[t].a.toFixed(2), +B[t].z.toFixed(2), lab]);
    });
    return chords;
  }
  async function essentiaRecognize(buf, onProgress){
    const e = await essentia();
    const x = await resample(buf, ESS_SR), dur = x.length / ESS_SR;
    const F = await features(e, x, onProgress);
    if(onProgress){ onProgress(0.65); await tick(); }
    // key over the whole song (Essentia's own key pipeline on the audio)
    const av = e.arrayToVector(x);
    const k = e.KeyExtractor(av, true, ESS_FRAME, ESS_HOP, 12, 3500, 60, 25, 0.2, 'bgate', ESS_SR);
    try{ av.delete(); }catch(err){}
    const t = PCS[k.key] ?? 0, minor = k.scale === 'minor', tonic = minor ? (t + 3) % 12 : t;
    if(onProgress){ onProgress(0.75); await tick(); }
    const bt = await beats(e, buf, dur);
    if(onProgress){ onProgress(0.95); await tick(); }
    const chords = decode(F, bt.ticks, tonic, dur);
    return {key:KEYS[tonic], mode:'major', engine:'essentia2', bpm:Math.round(bt.bpm), detected:{tonic:KEYS[t], minor, strength:k.strength}, chords};
  }
  const SR = 11025, N = 4096, HOP = 2048;
  const KEYS_OUT = ['C','Db','D','Eb','E','F','F#','G','Ab','A','Bb','B'];

  async function toMono11k(buf){
    const len = Math.ceil(buf.duration * SR);
    const ctx = new OfflineAudioContext(1, len, SR);
    const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination); src.start();
    return (await ctx.startRendering()).getChannelData(0);
  }
  // ---------- fallback: built-in template matcher (no dependencies) ----------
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
  async function templateRecognize(buf, opts = {}){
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
    return {key:KEYS_OUT[tonic], mode:'major', engine:'template', detected:{tonic:KEYS_OUT[k.r], minor:k.minor}, chords};
  }
  async function recognize(buf, onProgress){
    try{ return await essentiaRecognize(buf, onProgress); }
    catch(err){ console.warn('Essentia failed, using the built-in matcher', err); return templateRecognize(buf); }
  }
  window.ChordRecog = {recognize, essentiaRecognize, templateRecognize, preload:() => essentia().catch(() => null)};
})();
