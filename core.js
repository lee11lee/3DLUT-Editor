/* LUT core: .cube parsing/writing, PCHIP, curve extraction, delta application. Pure functions. */
(function (root) {
  'use strict';

  function parseCube(text) {
    const eol = text.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
    const trailingEol = /\r?\n$/.test(text);
    const lines = text.split(/\r?\n/);
    if (trailingEol) lines.pop();
    const header = [];
    let size = 0, title = null, dmin = [0, 0, 0], dmax = [1, 1, 1];
    let i = 0;
    const num = /^[\s]*[-+]?(\d|\.\d)/;
    for (; i < lines.length; i++) {
      const raw = lines[i], t = raw.trim();
      if (t === '' || t[0] === '#') { header.push(raw); continue; }
      if (num.test(t)) break;
      const kw = t.split(/\s+/)[0].toUpperCase();
      const args = t.split(/\s+/).slice(1);
      if (kw === 'LUT_3D_SIZE') size = parseInt(args[0], 10);
      else if (kw === 'LUT_1D_SIZE') throw new Error('1D LUTs are not supported here, only 3D LUTs.');
      else if (kw === 'TITLE') title = t.slice(5).trim().replace(/^"|"$/g, '');
      else if (kw === 'DOMAIN_MIN') dmin = args.slice(0, 3).map(Number);
      else if (kw === 'DOMAIN_MAX') dmax = args.slice(0, 3).map(Number);
      else if (kw === 'LUT_3D_INPUT_RANGE') { dmin = [+args[0], +args[0], +args[0]]; dmax = [+args[1], +args[1], +args[1]]; }
      header.push(raw);
    }
    if (!size) throw new Error('No LUT_3D_SIZE found in the header.');
    if (size < 2 || size > 256) throw new Error('Invalid grid size ' + size + '.');
    const n3 = size * size * size;
    const data = new Float64Array(n3 * 3);
    let k = 0, decimals = 0, sep = ' ';
    const first = i;
    for (; i < lines.length; i++) {
      const t = lines[i].trim();
      if (t === '' || t[0] === '#') continue;
      if (k >= n3) throw new Error('More data lines than ' + size + '³ = ' + n3 + '.');
      const p = t.split(/\s+/);
      if (p.length < 3) throw new Error('Line ' + (i + 1) + ' does not have three values.');
      const o = k * 3;
      for (let c = 0; c < 3; c++) {
        const v = Number(p[c]);
        if (!isFinite(v)) throw new Error('Line ' + (i + 1) + ': "' + p[c] + '" is not a number.');
        data[o + c] = v;
      }
      if (k < 64) {
        for (let c = 0; c < 3; c++) { const d = p[c].indexOf('.'); if (d >= 0) decimals = Math.max(decimals, p[c].length - d - 1); }
        if (k === 0 && lines[i].indexOf('\t') >= 0) sep = '\t';
      }
      k++;
    }
    if (k !== n3) throw new Error('Expected ' + n3 + ' grid values (' + size + '³), found ' + k + '.');
    return { size, title, domainMin: dmin, domainMax: dmax, header, data, decimals: decimals || 6, sep, eol, trailingEol };
  }

  function writeCube(lut, data) {
    data = data || lut.data;
    const d = lut.decimals, s = lut.sep, n = data.length / 3;
    const out = new Array(lut.header.length + n);
    let j = 0;
    for (const h of lut.header) out[j++] = h;
    for (let k = 0; k < n; k++) {
      const o = k * 3;
      out[j++] = fmt(data[o], d) + s + fmt(data[o + 1], d) + s + fmt(data[o + 2], d);
    }
    return out.join(lut.eol) + (lut.trailingEol ? lut.eol : '');
  }
  function fmt(v, d) { const r = v.toFixed(d); return r.charCodeAt(0) === 45 && +r === 0 ? r.slice(1) : r; }

  /* Gray axis (R=G=B): per channel N output samples, x = i/(N-1). */
  function grayAxis(lut) {
    const N = lut.size, out = [new Float64Array(N), new Float64Array(N), new Float64Array(N)];
    for (let i = 0; i < N; i++) {
      const o = (i + i * N + i * N * N) * 3;
      out[0][i] = lut.data[o]; out[1][i] = lut.data[o + 1]; out[2][i] = lut.data[o + 2];
    }
    return out;
  }

  /* Monotone cubic (Fritsch–Carlson / PCHIP) */
  function pchipSlopes(x, y) {
    const n = x.length, d = new Float64Array(n);
    if (n < 2) return d;
    const h = new Float64Array(n - 1), del = new Float64Array(n - 1);
    for (let k = 0; k < n - 1; k++) { h[k] = x[k + 1] - x[k]; del[k] = (y[k + 1] - y[k]) / h[k]; }
    if (n === 2) { d[0] = d[1] = del[0]; return d; }
    for (let k = 1; k < n - 1; k++) {
      if (del[k - 1] * del[k] <= 0) d[k] = 0;
      else { const w1 = 2 * h[k] + h[k - 1], w2 = h[k] + 2 * h[k - 1]; d[k] = (w1 + w2) / (w1 / del[k - 1] + w2 / del[k]); }
    }
    d[0] = endSlope(h[0], h[1], del[0], del[1]);
    d[n - 1] = endSlope(h[n - 2], h[n - 3], del[n - 2], del[n - 3]);
    return d;
  }
  function endSlope(h0, h1, d0, d1) {
    let s = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
    if (Math.sign(s) !== Math.sign(d0)) s = 0;
    else if (Math.sign(d0) !== Math.sign(d1) && Math.abs(s) > Math.abs(3 * d0)) s = 3 * d0;
    return s;
  }
  function makePchip(x, y) {
    const d = pchipSlopes(x, y), n = x.length;
    return function (t) {
      if (t <= x[0]) return y[0];
      if (t >= x[n - 1]) return y[n - 1];
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (x[m] <= t) lo = m; else hi = m; }
      const h = x[hi] - x[lo], s = (t - x[lo]) / h, s2 = s * s, s3 = s2 * s;
      return (2 * s3 - 3 * s2 + 1) * y[lo] + (s3 - 2 * s2 + s) * h * d[lo] + (-2 * s3 + 3 * s2) * y[hi] + (s3 - s2) * h * d[hi];
    };
  }

  /* Greedy reduction of N samples to `count` control points minimising PCHIP error. */
  /* ysList: one or more curves sharing the same x positions; error = max over curves */
  function reduceCurves(ysList, count) {
    const N = ysList[0].length; count = Math.min(count, N);
    const xs = new Float64Array(N); for (let i = 0; i < N; i++) xs[i] = i / (N - 1);
    const sel = [0, N - 1];
    while (sel.length < count) {
      sel.sort((a, b) => a - b);
      const fs = ysList.map(ys => makePchip(sel.map(i => xs[i]), sel.map(i => ys[i])));
      let best = -1, err = -1;
      for (let i = 0; i < N; i++) {
        if (sel.indexOf(i) >= 0) continue;
        let e = 0; for (let c = 0; c < ysList.length; c++) e = Math.max(e, Math.abs(fs[c](xs[i]) - ysList[c][i]));
        if (e > err + 1e-12) { err = e; best = i; }
      }
      if (err < 1e-7) { // curve already exact: fill the largest gaps evenly
        let g = 0, at = -1;
        for (let k = 0; k < sel.length - 1; k++) if (sel[k + 1] - sel[k] > g) { g = sel[k + 1] - sel[k]; at = k; }
        if (g < 2) break;
        best = (sel[at] + sel[at + 1]) >> 1;
      }
      sel.push(best);
    }
    sel.sort((a, b) => a - b);
    return ysList.map(ys => ({ x: Float64Array.from(sel, i => xs[i]), y: Float64Array.from(sel, i => ys[i]), idx: sel }));
  }

  /* Per-channel delta. For a grid output value v we look up where v sits on the
     original grey curve (inverse). Where the curve is flat (e.g. crushed blacks),
     v maps to a whole input range [xa, xb]; there we use the grid point's own input
     coordinate, clamped into that range. Grey-axis points therefore get exactly
     edit(x) - orig(x), and colours keep their character. */
  function buildDeltaTable(diag, orig, edit, M) {
    M = M || 16384;
    const N = diag.length;
    let zero = true;
    for (let k = 0; k < orig.y.length; k++) if (orig.y[k] !== edit.y[k]) { zero = false; break; }
    if (zero) return null;
    const mono = new Float64Array(N); let m = -Infinity;
    for (let i = 0; i < N; i++) { m = Math.max(m, diag[i]); mono[i] = m; }
    const fo = makePchip(orig.x, orig.y), fe = makePchip(edit.x, edit.y);
    const d = new Float64Array(M);
    for (let j = 0; j < M; j++) { const x = j / (M - 1); d[j] = fe(x) - fo(x); }
    let lo = Infinity, loAt = 0, hiAt = 0, nonmono = false;
    for (let i = 0; i < N; i++) { if (diag[i] < lo) { lo = diag[i]; loAt = i; } if (diag[i] > diag[hiAt]) hiAt = i; if (i && diag[i] < diag[i - 1]) nonmono = true; }
    return { mono, N, M, d, lo, hi: mono[N - 1], nonmono, diag: Float64Array.from(diag), loAt, hiAt };
  }
  function deltaAt(tb, v, xin) {
    const mono = tb.mono, N = tb.N;
    if (tb.nonmono && xin !== undefined) {
      // source curve falls somewhere: of all input positions that give this output value,
      // use the one nearest to the point's own coordinate (exact on the grey axis)
      const g = tb.diag; let best = -1, bd = Infinity;
      for (let i = 0; i < N - 1; i++) {
        const a = g[i], b = g[i + 1];
        if ((v < a && v < b) || (v > a && v > b)) continue;
        const x = (a === b ? i + Math.min(1, Math.max(0, xin * (N - 1) - i)) : i + (v - a) / (b - a)) / (N - 1);
        const dd = Math.abs(x - xin); if (dd < bd) { bd = dd; best = x; }
      }
      const x = best >= 0 ? best : (v > tb.hi ? tb.hiAt : tb.loAt) / (N - 1);
      const p = x * (tb.M - 1), i = Math.min(tb.M - 2, p | 0), f = p - i;
      return tb.d[i] + (tb.d[i + 1] - tb.d[i]) * f;
    }
    // first index with mono >= v
    let lo = 0, hi = N;
    while (lo < hi) { const k = (lo + hi) >> 1; if (mono[k] < v) lo = k + 1; else hi = k; }
    const first = lo;
    // last index with mono <= v
    lo = -1; hi = N - 1;
    while (lo < hi) { const k = (lo + hi + 1) >> 1; if (mono[k] <= v) lo = k; else hi = k - 1; }
    const last = lo;
    let xa, xb;
    if (first === 0) xa = 0; else if (first >= N) xa = 1; else xa = (first - 1 + (v - mono[first - 1]) / (mono[first] - mono[first - 1])) / (N - 1);
    if (last < 0) xb = 0; else if (last >= N - 1) xb = 1; else xb = (last + (v - mono[last]) / (mono[last + 1] - mono[last])) / (N - 1);
    if (xb < xa) xb = xa;
    let x = xin === undefined ? (xa + xb) / 2 : xin < xa ? xa : xin > xb ? xb : xin;
    const p = x * (tb.M - 1), i = Math.min(tb.M - 2, p | 0), f = p - i;
    return tb.d[i] + (tb.d[i + 1] - tb.d[i]) * f;
  }

  /* Apply delta tables to RGB triplets. N: grid size. diagonal=true when src is the
     N-entry grey axis, otherwise the full N³ grid (red fastest). */
  function applyDeltas(src, tables, clamp, N, diagonal, fix) {
    const dst = new Float64Array(src);
    const n = src.length / 3, inv = 1 / (N - 1);
    for (let c = 0; c < 3; c++) {
      const tb = tables[c], fx = fix && fix.off[c], fb = fix && fix.base[c];
      if (!tb && !fx) continue;
      for (let k = 0; k < n; k++) {
        let coord;
        if (diagonal) coord = k;
        else coord = c === 0 ? k % N : c === 1 ? ((k / N) | 0) % N : (k / (N * N)) | 0;
        const o = k * 3 + c;
        let v = src[o];
        if (tb) {
          let d = deltaAt(tb, v, coord * inv);
          // beyond the grey axis' own range (brighter than its white, darker than its black)
          // a lift or drop fades out towards the output limit instead of clipping
          if (clamp && d > 0 && v > tb.hi) d *= Math.max(0, clamp[1] - v) / Math.max(1e-9, clamp[1] - tb.hi);
          else if (clamp && d < 0 && v < tb.lo) d *= Math.max(0, v - clamp[0]) / Math.max(1e-9, tb.lo - clamp[0]);
          v += d;
        }
        if (clamp) v = v < clamp[0] ? clamp[0] : v > clamp[1] ? clamp[1] : v;
        if (fx && fx[coord]) {
          // full offset on the grey axis; off the axis it fades out towards the output
          // limits, so colours that are already near white or black are not pushed into clipping
          const f = fx[coord], e = fb[coord];
          if (clamp && f > 0 && v > e) v += f * (clamp[1] - v) / Math.max(1e-9, clamp[1] - e);
          else if (clamp && f < 0 && v < e) v += f * (v - clamp[0]) / Math.max(1e-9, e - clamp[0]);
          else v += f;
          if (clamp) v = v < clamp[0] ? clamp[0] : v > clamp[1] ? clamp[1] : v;
        }
        dst[o] = v;
      }
    }
    return dst;
  }

  function dataRange(data) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < data.length; i++) { const v = data[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
    return [lo, hi];
  }

  /* Encodings for preview wedges */
  const CIN_OFF = Math.pow(10, (95 - 685) / 300);
  function linToCineon(l) { return (685 + 300 * Math.log10(Math.max(l, 0) * (1 - CIN_OFF) + CIN_OFF)) / 1023; }
  function linToLogC3(x) { return x > 0.010591 ? 0.247190 * Math.log10(5.555556 * x + 0.052272) + 0.385537 : 5.367655 * x + 0.092809; }

  /* CRC32 + single-file ZIP (deflate when CompressionStream exists) */
  let crcT = null;
  function crc32(u8) {
    if (!crcT) { crcT = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; } }
    let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = crcT[(c ^ u8[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  async function zipOne(name, u8) {
    let comp = u8, method = 0;
    if (typeof CompressionStream !== 'undefined') {
      try {
        const cs = new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate-raw'));
        comp = new Uint8Array(await new Response(cs).arrayBuffer()); method = 8;
      } catch (e) { comp = u8; method = 0; }
    }
    const nm = new TextEncoder().encode(name), crc = crc32(u8);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, method, true);
    lh.setUint16(10, 0, true); lh.setUint16(12, 0x21, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, comp.length, true); lh.setUint32(22, u8.length, true); lh.setUint16(26, nm.length, true); lh.setUint16(28, 0, true);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, method, true); ch.setUint16(12, 0, true); ch.setUint16(14, 0x21, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, comp.length, true); ch.setUint32(24, u8.length, true); ch.setUint16(28, nm.length, true);
    ch.setUint32(42, 0, true);
    const cdOff = 30 + nm.length + comp.length, cdSize = 46 + nm.length;
    const eo = new DataView(new ArrayBuffer(22));
    eo.setUint32(0, 0x06054b50, true); eo.setUint16(8, 1, true); eo.setUint16(10, 1, true);
    eo.setUint32(12, cdSize, true); eo.setUint32(16, cdOff, true);
    return new Blob([lh, nm, comp, ch, nm, eo], { type: 'application/zip' });
  }

  /* Neutral identity LUT, used as a placeholder until the user loads a .cube */
  function identityLut(N) {
    N = N || 17;
    const data = new Float64Array(N * N * N * 3);
    for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
      const o = (r + g * N + b * N * N) * 3;
      data[o] = r / (N - 1); data[o + 1] = g / (N - 1); data[o + 2] = b / (N - 1);
    }
    return { size: N, title: null, domainMin: [0, 0, 0], domainMax: [1, 1, 1], header: ['LUT_3D_SIZE ' + N], data, decimals: 7, sep: ' ', eol: '\n', trailingEol: true };
  }


  /* ---------- 1D LUT ---------- */
  /* Build a 1D LUT (size entries, 3 columns) from per-channel N-sample grey-axis curves.
     'linear' (default): linear between grid points, exactly as a 3D LUT is interpolated
     along its grey axis; every slope is at least the smallest grid step.
     'pchip': smooth monotone cubic. Plain PCHIP can get flatter than the grid between two
     points, so it runs on y - s*x (s = the smallest grid slope, capped at minSlope) and adds
     s*x back: the shifted data never falls, PCHIP keeps it non-falling, so the result is
     never flatter than s anywhere and stays invertible whenever the grid is. */
  function curvesTo1D(curves, size, mode, minSlope) {
    const N = curves[0].length, xs = Float64Array.from({ length: N }, (_, i) => i / (N - 1));
    const lin = y => t => { const p = Math.min(Math.max(t, 0), 1) * (N - 1), i = Math.min(N - 2, Math.floor(p)), u = p - i; return y[i] + (y[i + 1] - y[i]) * u; };
    const smooth = y => {
      const sg = y[N - 1] >= y[0] ? 1 : -1;
      let ms = Infinity; for (let i = 1; i < N; i++) ms = Math.min(ms, sg * (y[i] - y[i - 1]) * (N - 1));
      let sl = Math.max(0, ms); if (minSlope) sl = Math.min(sl, minSlope); sl *= 0.999 * sg;
      const f = makePchip(xs, Float64Array.from(y, (v, i) => v - sl * xs[i]));
      return t => f(t) + sl * t;
    };
    const fs = curves.map(mode === 'pchip' ? smooth : lin);
    const out = [0, 1, 2].map(() => new Float64Array(size));
    for (let c = 0; c < 3; c++) { const f = fs[Math.min(c, fs.length - 1)]; for (let i = 0; i < size; i++) out[c][i] = f(i / (size - 1)); }
    return out;
  }
  /* Invertibility: strictly increasing (or strictly decreasing) per channel.
     minStep: steps smaller than this (in output units) also count as bad, because the
     inverse would be too steep there to be usable. */
  function checkInvertible(col, minStepReq) {
    const req = minStepReq || 0;
    const n = col.length; let up = 0, down = 0, flat = 0, minStep = Infinity, bad = [];
    for (let i = 1; i < n; i++) {
      const d = col[i] - col[i - 1];
      if (d > 0) up++; else if (d < 0) down++; else flat++;
      minStep = Math.min(minStep, d);
    }
    const inc = up >= down;
    for (let i = 1; i < n; i++) { const d = (col[i] - col[i - 1]) * (inc ? 1 : -1); if (d <= 0 || d < req) bad.push(i); }
    const range = Math.abs(col[n - 1] - col[0]);
    return { ok: bad.length === 0, increasing: inc, flat, reversals: inc ? down : up, bad, minStep: inc ? minStep : -Math.max(...Array.from({ length: n - 1 }, (_, i) => col[i + 1] - col[i])), range };
  }
  /* Pool-adjacent-violators: L2-closest non-decreasing sequence. */
  function pava(z) {
    const n = z.length, val = new Float64Array(n), wt = new Float64Array(n), len = new Int32Array(n);
    let k = -1;
    for (let i = 0; i < n; i++) {
      k++; val[k] = z[i]; wt[k] = 1; len[k] = 1;
      while (k > 0 && val[k - 1] > val[k]) {
        const w = wt[k - 1] + wt[k];
        val[k - 1] = (val[k - 1] * wt[k - 1] + val[k] * wt[k]) / w; wt[k - 1] = w; len[k - 1] += len[k]; k--;
      }
    }
    const out = new Float64Array(n); let p = 0;
    for (let b = 0; b <= k; b++) for (let j = 0; j < len[b]; j++) out[p++] = val[b];
    return out;
  }
  /* Project onto sequences with every step >= eps (strictly increasing), L2-minimal,
     optionally kept inside [lo, hi]. In z = y - eps*i the box becomes constant, and the
     bounded isotonic solution is the clipped unbounded one. */
  function projectStrict(y, eps, lo, hi) {
    const n = y.length, z = new Float64Array(n);
    if (lo === undefined) lo = -Infinity; if (hi === undefined) hi = Infinity;
    if (hi - lo < eps * (n - 1)) eps = Math.max(0, (hi - lo) / (n - 1));
    for (let i = 0; i < n; i++) z[i] = y[i] - eps * i;
    const w = pava(z), zl = lo, zh = hi - eps * (n - 1);
    for (let i = 0; i < n; i++) { let v = w[i]; if (v < zl) v = zl; if (v > zh) v = zh; w[i] = v + eps * i; }
    return w;
  }
  function gaussSmooth(d, sigma) {
    const n = d.length, r = Math.ceil(sigma * 3), k = [];
    for (let j = -r; j <= r; j++) k.push(Math.exp(-(j * j) / (2 * sigma * sigma)));
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0, ws = 0;
      for (let j = -r; j <= r; j++) { const q = i + j; if (q < 0 || q >= n) continue; s += d[q] * k[j + r]; ws += k[j + r]; }
      out[i] = s / ws;
    }
    return out;
  }
  /* Envelope that keeps both end points: in the lower part the running maximum from
     the left (a dip after black is lifted to the black level), in the upper part the
     running minimum from the right (a bump before white is lowered to the white level).
     So white is never raised (nothing gets pushed into clipping) and black never lowered.
     The blend may have tiny violations where the weight changes; projectStrict cleans them. */
  function envelope(y) {
    const n = y.length, U = new Float64Array(n), L = new Float64Array(n);
    let m = -Infinity; for (let i = 0; i < n; i++) { m = Math.max(m, y[i]); U[i] = m; }
    m = Infinity; for (let i = n - 1; i >= 0; i--) { m = Math.min(m, y[i]); L[i] = m; }
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const t = Math.min(1, Math.max(0, (i / (n - 1) - 0.15) / 0.45)), w = t * t * (3 - 2 * t);
      out[i] = (1 - w) * U[i] + w * L[i];
    }
    return out;
  }
  /* Gaussian-weighted local quadratic fit: smooths wiggles without pulling a bent curve
     (such as a highlight shoulder) inwards the way a plain average does. */
  function localQuad(d, sigma) {
    const n = d.length, r = Math.ceil(sigma * 3), k = [], out = new Float64Array(n);
    for (let j = -r; j <= r; j++) k.push(Math.exp(-(j * j) / (2 * sigma * sigma)));
    for (let i = 0; i < n; i++) {
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
      for (let j = -r; j <= r; j++) {
        const q = i + j; if (q < 0 || q >= n) continue;
        const w = k[j + r], x = j / r, x2 = x * x, v = d[q];
        s0 += w; s1 += w * x; s2 += w * x2; s3 += w * x2 * x; s4 += w * x2 * x2; t0 += w * v; t1 += w * v * x; t2 += w * v * x2;
      }
      // solve [s0 s1 s2; s1 s2 s3; s2 s3 s4] c = [t0 t1 t2] for c0 (value at x = 0)
      const det = s0 * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s3 * s2) + s2 * (s1 * s3 - s2 * s2);
      out[i] = Math.abs(det) < 1e-18 ? d[i] : (t0 * (s2 * s4 - s3 * s3) - s1 * (t1 * s4 - s3 * t2) + s2 * (t1 * s3 - s2 * t2)) / det;
    }
    return out;
  }
  /* Make a column strictly monotonic with a small, smooth change.
     minSlope is in output units per full input range. */
  function makeInvertible(col, opts) {
    opts = opts || {};
    const n = col.length, info = checkInvertible(col), sign = info.increasing ? 1 : -1;
    const y = Float64Array.from(col, v => v * sign);
    const eps = (opts.minSlope || 0.01) / (n - 1);
    const sigma = opts.sigma || Math.min(128, Math.max(1.5, n / 32));
    // output bounds (e.g. 0..1 for a clamped LUT): never push values outside, or they get clipped flat again
    let lo = opts.lo === undefined ? -Infinity : opts.lo, hi = opts.hi === undefined ? Infinity : opts.hi;
    if (sign < 0) [lo, hi] = [-hi, -lo];
    // 1. closest strictly rising curve (pool-adjacent-violators, L2): a bump before white is
    //    averaged with the dip after it, so white moves only as much as needed and never
    //    beyond the curve's own min/max.
    let fixed = projectStrict(y, eps, lo, hi);
    // 2. smooth the corrected region itself (not only the change), so the result is a soft
    //    shoulder instead of straight min-slope segments; the rest of the curve stays as is.
    const mask = new Float64Array(n); for (let i = 0; i < n; i++) mask[i] = Math.abs(fixed[i] - y[i]) > 1e-7 ? 1 : 0;
    const w = gaussSmooth(mask, sigma).map(v => Math.min(1, v * 2));
    for (let it = 0; it < 12; it++) {
      const sm = localQuad(fixed, sigma * 1.5), cand = new Float64Array(n);
      for (let i = 0; i < n; i++) cand[i] = (1 - w[i]) * y[i] + w[i] * sm[i];
      fixed = projectStrict(cand, eps, lo, hi);
    }
    let maxD = 0, sum = 0, changed = 0;
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) { out[i] = fixed[i] * sign; const d = Math.abs(out[i] - col[i]); maxD = Math.max(maxD, d); sum += d * d; if (d > 1e-7) changed++; }
    return { col: out, maxChange: maxD, rms: Math.sqrt(sum / n), changed };
  }
  /* Inverse of a strictly monotonic column, sampled over [lo, hi] of its output. */
  function invert1D(col, size, lo, hi) {
    const n = col.length, inc = col[n - 1] >= col[0], out = new Float64Array(size);
    for (let j = 0; j < size; j++) {
      const v = lo + (hi - lo) * j / (size - 1);
      let a = 0, b = n - 1;
      const f = i => inc ? col[i] : -col[i], t = inc ? v : -v;
      if (t <= f(0)) { out[j] = 0; continue; }
      if (t >= f(n - 1)) { out[j] = 1; continue; }
      while (b - a > 1) { const m = (a + b) >> 1; if (f(m) <= t) a = m; else b = m; }
      out[j] = (a + (t - f(a)) / (f(b) - f(a))) / (n - 1);
    }
    return out;
  }
  /* Round trip of a 1D LUT and its inverse, both applied with linear interpolation (as
     grading apps do), after rounding to the export precision. Returns the largest
     |inverse(forward(x)) - x| over the input range (0-1 units), where it happens, and the
     steepest slope of the inverse (how much it amplifies noise or banding). */
  function roundTrip(col, inv, decimals) {
    const qf = decimals ? Math.pow(10, decimals) : 0, q = a => qf ? Float64Array.from(a, v => Math.round(v * qf) / qf) : a;
    const f = q(col), g = q(inv);
    const lerp = (a, t) => { const n = a.length, p = (t < 0 ? 0 : t > 1 ? 1 : t) * (n - 1), i = Math.min(n - 2, Math.floor(p)), u = p - i; return a[i] + (a[i + 1] - a[i]) * u; };
    const S = Math.max(20000, col.length * 4);
    let max = 0, at = 0;
    for (let k = 0; k <= S; k++) { const x = k / S, e = Math.abs(lerp(g, lerp(f, x)) - x); if (e > max) { max = e; at = x; } }
    let slope = 0; for (let i = 1; i < g.length; i++) slope = Math.max(slope, Math.abs(g[i] - g[i - 1]) * (g.length - 1));
    return { max, at, slope };
  }
  /* Invertibility layer for the 3D LUT: per channel, an offset by grid coordinate that
     makes the edited grey axis (diag, N x 3 interleaved) strictly rising with at least
     minSlope. Source LUTs often wiggle from one grid point to the next near white, which
     smooth control-point curves cannot follow, so the offset works on the grid itself.
     Off the grey axis each channel gets the offset of its own coordinate. The result stays
     within the curve's own min and max, so white and black never get pushed to clipping. */
  function invertibleFix(diag, N, clamp, minSlope, sigma) {
    const off = [], base = [], info = [];
    for (let c = 0; c < 3; c++) {
      const e = Float64Array.from({ length: N }, (_, i) => diag[i * 3 + c]);
      const t = checkInvertible(e, minSlope / (N - 1) * 0.9).ok ? e : makeInvertible(e, { minSlope, lo: Math.max(clamp ? clamp[0] : -Infinity, Math.min(...e)), hi: Math.min(clamp ? clamp[1] : Infinity, Math.max(...e)), sigma }).col;
      const f = Float64Array.from(t, (v, i) => v - e[i]);
      off.push(f); base.push(e); info.push(f.reduce((m, v) => Math.max(m, Math.abs(v)), 0));
    }
    return { fix: { off, base }, max: Math.max(...info) };
  }

  /* Move the control points so the curves themselves follow the invertible target.
     diagRGB: source grey axis (N x 3), orig/ctrl: per-channel {x, y}. Returns new ctrl y
     arrays. Wiggles finer than the control-point spacing are left for invertibleFix. */
  function invertibleCurves(diagRGB, N, orig, ctrl, clamp, minSlope) {
    const ys = ctrl.map(k => Float64Array.from(k.y));
    const evalDiag = () => applyDeltas(diagRGB, [0, 1, 2].map(c => buildDeltaTable(diagRGB.filter((_, i) => i % 3 === c), orig[c], { x: ctrl[c].x, y: ys[c] })), clamp, N, true);
    // the target is computed once from the curves as they are; the points then move towards it
    const d0 = evalDiag(), { fix } = invertibleFix(d0, N, clamp, minSlope);
    const T = [0, 1, 2].map(c => Float64Array.from({ length: N }, (_, i) => d0[i * 3 + c] + fix.off[c][i]));
    for (let it = 0; it < 4; it++) {
      const diag = it ? evalDiag() : d0;
      let moved = 0;
      for (let c = 0; c < 3; c++) {
        for (let k = 0; k < ys[c].length; k++) {
          const p = ctrl[c].x[k] * (N - 1), i = Math.min(N - 2, Math.floor(p)), u = p - i;
          const dv = (T[c][i] - diag[i * 3 + c]) * (1 - u) + (T[c][i + 1] - diag[(i + 1) * 3 + c]) * u;
          ys[c][k] += dv; if (clamp) ys[c][k] = Math.min(clamp[1], Math.max(clamp[0], ys[c][k]));
          moved = Math.max(moved, Math.abs(dv));
        }
      }
      if (moved < 1e-6) break;
    }
    return ys;
  }

  /* A 1D curve covers only its own output range (say 0.014-0.947), but a 3D LUT's channels
     reach further (say 0-0.975). In the chain 3D -> inverse -> 1D every value outside that
     range was clipped to the curve's ends, which shifted highlight and shadow colours.
     So the forward LUT is extended past its input range (linear, reaching 0 and 1 at
     -ext and 1 + ext) and the inverse maps every value 0-1 into that wider input range.
     Returns forward samples over [x0, x1] (normalised input) and the inverse over 0-1. */
  function extended1D(col, opts) {
    opts = opts || {};
    const n = col.length, ext = opts.ext || 0.25, lo = opts.lo === undefined ? 0 : opts.lo, hi = opts.hi === undefined ? 1 : opts.hi;
    const inc = col[n - 1] >= col[0], f0 = col[0], f1 = col[n - 1], tiny = 1e-4;
    const loEnd = inc ? lo : hi, hiEnd = inc ? hi : lo; // values the curve has to reach at the extended ends
    const e0 = opts.e0 !== undefined ? opts.e0 : Math.abs(f0 - loEnd) > tiny ? ext : 0, e1 = opts.e1 !== undefined ? opts.e1 : Math.abs(hiEnd - f1) > tiny ? ext : 0;
    const s0 = e0 ? (f0 - loEnd) / e0 : 0, s1 = e1 ? (hiEnd - f1) / e1 : 0;
    const x0 = -e0, x1 = 1 + e1;
    const f = x => {
      if (x < 0) return f0 + s0 * x;
      if (x > 1) return f1 + s1 * (x - 1);
      const p = x * (n - 1), i = Math.min(n - 2, Math.floor(p)), u = p - i; return col[i] + (col[i + 1] - col[i]) * u;
    };
    const fsize = opts.size || n, fwd = new Float64Array(fsize);
    for (let i = 0; i < fsize; i++) fwd[i] = f(x0 + (x1 - x0) * i / (fsize - 1));
    // inverse over outputs 0-1: inside the curve by search, outside analytically
    const isize = opts.invSize || n, inv = new Float64Array(isize), sg = inc ? 1 : -1;
    for (let j = 0; j < isize; j++) {
      const v = j / (isize - 1), t = sg * v;
      let x;
      if (t <= sg * f0) x = s0 ? (v - f0) / s0 : 0;
      else if (t >= sg * f1) x = s1 ? 1 + (v - f1) / s1 : 1;
      else {
        let a = 0, b = n - 1;
        while (b - a > 1) { const m = (a + b) >> 1; if (sg * col[m] <= t) a = m; else b = m; }
        x = (a + (v - col[a]) / (col[b] - col[a])) / (n - 1);
      }
      inv[j] = Math.min(x1, Math.max(x0, x));
    }
    return { fwd, inv, x0, x1 };
  }
  /* The chain value -> inverse -> forward, both linear tables, after rounding to the export
     precision: largest |forward(inverse(v)) - v| over v in 0-1 and where. */
  function chainError(E, decimals) {
    const qf = decimals ? Math.pow(10, decimals) : 0, q = a => qf ? Float64Array.from(a, v => Math.round(v * qf) / qf) : a;
    const F = q(E.fwd), I = q(E.inv);
    const lerp = (a, t) => { const n = a.length, p = (t < 0 ? 0 : t > 1 ? 1 : t) * (n - 1), i = Math.min(n - 2, Math.floor(p)), u = p - i; return a[i] + (a[i + 1] - a[i]) * u; };
    let max = 0, at = 0; const S = Math.max(20000, I.length * 2);
    for (let k = 0; k <= S; k++) { const v = k / S, x = lerp(I, v), w = lerp(F, (x - E.x0) / (E.x1 - E.x0)), e = Math.abs(w - v); if (e > max) { max = e; at = v; } }
    let slope = 0; for (let i = 1; i < I.length; i++) slope = Math.max(slope, Math.abs(I[i] - I[i - 1]) * (I.length - 1));
    return { max, at, slope };
  }

  /* Trilinear interpolation along the grey axis also mixes in the six grid points next to it
     in each cell, which in many LUTs carry a slight tint. Along the diagonal trilinear is a
     cubic with control values D_i, mean(three one-step neighbours), mean(three two-step
     neighbours), D_i+1; tetrahedral is the straight line between D_i and D_i+1. Shifting
     the neighbours so that their mean differs from the straight line only by a grey
     amount makes a grey ramp exactly as neutral as with tetrahedral, with the smallest
     possible change (each neighbour belongs to one diagonal cell only). With exact, the
     neighbours' mean lands exactly on the straight line, so a grey ramp follows the grey
     axis exactly as with tetrahedral (needed when a steep inverse follows: the small
     bulge of trilinear between grid points would be amplified into bands). */
  function neutralizeTrilinear(grid, N, exact) {
    const out = new Float64Array(grid), at = (r, g, b) => (r + g * N + b * N * N) * 3;
    let maxChange = 0;
    for (let i = 0; i < N - 1; i++) {
      const D0 = at(i, i, i), D1 = at(i + 1, i + 1, i + 1);
      const sets = [[[i + 1, i, i], [i, i + 1, i], [i, i, i + 1]], [[i + 1, i + 1, i], [i + 1, i, i + 1], [i, i + 1, i + 1]]];
      sets.forEach((set, s) => {
        const wa = s ? 1 / 3 : 2 / 3, target = [0, 1, 2].map(c => wa * grid[D0 + c] + (1 - wa) * grid[D1 + c]);
        const mean = [0, 1, 2].map(c => set.reduce((m, p) => m + grid[at(...p) + c], 0) / 3);
        const dev = [0, 1, 2].map(c => mean[c] - target[c]), grey = (dev[0] + dev[1] + dev[2]) / 3;
        for (const p of set) for (let c = 0; c < 3; c++) { const d = (exact ? 0 : grey) - dev[c]; out[at(...p) + c] += d; maxChange = Math.max(maxChange, Math.abs(d)); }
      });
    }
    return { grid: out, maxChange };
  }
  /* Largest tint a grey ramp gets with trilinear interpolation compared with tetrahedral:
     max |(R-G)_tri - (R-G)_tet| and the same for B-G, and where. */
  function trilinearGreyTint(grid, N, steps) {
    steps = steps || 2048; let max = 0, atT = 0, tone = 0;
    const at = (r, g, b) => (r + g * N + b * N * N) * 3;
    for (let k = 0; k <= steps; k++) {
      const p = k / steps * (N - 1), i = Math.min(N - 2, Math.floor(p)), t = p - i;
      const w = [(1 - t) ** 3, t * (1 - t) ** 2, t * t * (1 - t), t ** 3], v = [0, 0, 0], l = [0, 0, 0];
      const pts = [[[i, i, i]], [[i + 1, i, i], [i, i + 1, i], [i, i, i + 1]], [[i + 1, i + 1, i], [i + 1, i, i + 1], [i, i + 1, i + 1]], [[i + 1, i + 1, i + 1]]];
      pts.forEach((set, j) => { for (const q of set) for (let c = 0; c < 3; c++) v[c] += w[j] * grid[at(...q) + c]; });
      for (let c = 0; c < 3; c++) l[c] = (1 - t) * grid[at(i, i, i) + c] + t * grid[at(i + 1, i + 1, i + 1) + c];
      const e = Math.max(Math.abs((v[0] - v[1]) - (l[0] - l[1])), Math.abs((v[2] - v[1]) - (l[2] - l[1])));
      if (e > max) { max = e; atT = k / steps; }
      tone = Math.max(tone, Math.abs(v[1] - l[1]));
    }
    return { max, at: atT, tone };
  }

  /* "Smooth slope": between control points a and b (fixed ends) lay the points on a rounded
     curve whose slope changes smoothly from the curve's slope coming into a to the slope
     leaving b, and never drops below minSlope. The slope profile is
     d(u) = lo + (hi - lo) * shape(u) with shape = (1 - u)^p for a shoulder (slope falling)
     or u^p for a toe (slope rising); p is chosen so the curve ends exactly at b. If the rise
     between a and b is too small for minSlope, b is raised (or a lowered at the top). */
  function smoothSlope(x, y, a, b, minSlope, lim) {
    const n = x.length, out = Float64Array.from(y), L = x[b] - x[a];
    lim = lim || [0, 1];
    const sec = (i, j) => (y[j] - y[i]) / Math.max(1e-9, x[j] - x[i]);
    let ma = a > 0 ? sec(a - 1, a) : sec(a, a + 1), mb = b < n - 1 ? sec(b, b + 1) : sec(b - 1, b);
    ma = Math.max(ma, minSlope); mb = Math.max(mb, minSlope);
    let ya = y[a], yb = y[b], moved = 0;
    if (yb - ya < minSlope * L * 1.02) { // not enough rise: raise b, or lower a if b would pass the top
      const need = minSlope * L * 1.02;
      if (ya + need <= lim[1]) { moved = ya + need - yb; yb = ya + need; } else { yb = Math.min(yb, lim[1]); moved = (yb - need) - ya; ya = yb - need; }
    }
    // keep the bend spread over the whole range instead of a sharp knee: the end slopes are
    // pulled towards the mean slope (at most 3x it on the steep side, at least 0.35x on the flat side)
    const mean = (yb - ya) / L;
    if (ma >= mb) { ma = Math.min(ma, 3 * mean); mb = Math.max(mb, Math.min(0.35 * mean, mean * 0.99)); }
    else { mb = Math.min(mb, 3 * mean); ma = Math.max(ma, Math.min(0.35 * mean, mean * 0.99)); }
    ma = Math.max(ma, minSlope); mb = Math.max(mb, minSlope);
    const R = yb - ya, lo = Math.min(ma, mb), hi = Math.max(ma, mb), fall = ma >= mb;
    let f;
    if (R > lo * L * 1.0001 && R < hi * L * 0.9999) {
      const p = Math.min(40, Math.max(0.05, (hi - lo) * L / (R - lo * L) - 1));
      // integral of the slope profile, u in 0..1
      f = u => fall ? ya + L * (lo * u + (hi - lo) * (1 - Math.pow(1 - u, p + 1)) / (p + 1))
                    : ya + L * (lo * u + (hi - lo) * Math.pow(u, p + 1) / (p + 1));
      const end = f(1); if (Math.abs(end - yb) > 1e-9) { const g = f; f = u => ya + (g(u) - ya) * (yb - ya) / (end - ya); }
    } else {
      // rise outside what the end slopes allow: monotone cubic Hermite with end slopes limited (Fritsch-Carlson)
      const s = R / L; let m0 = ma, m1 = mb; const al = m0 / s, be = m1 / s, t = al * al + be * be;
      if (t > 9) { const k = 3 / Math.sqrt(t); m0 = k * al * s; m1 = k * be * s; }
      f = u => { const h00 = 2 * u ** 3 - 3 * u ** 2 + 1, h10 = u ** 3 - 2 * u ** 2 + u, h01 = -2 * u ** 3 + 3 * u ** 2, h11 = u ** 3 - u ** 2; return h00 * ya + h10 * L * m0 + h01 * yb + h11 * L * m1; };
    }
    out[a] = ya; out[b] = yb;
    for (let k = a + 1; k < b; k++) out[k] = f((x[k] - x[a]) / L);
    return { y: out, moved };
  }

  function write1D(cols, opts) {
    const d = opts.decimals || 7, eol = opts.eol || '\n', n = cols[0].length;
    const lines = (opts.header || []).slice();
    lines.push('LUT_1D_SIZE ' + n);
    if (opts.inputRange) lines.push('LUT_1D_INPUT_RANGE ' + fmt(opts.inputRange[0], d) + ' ' + fmt(opts.inputRange[1], d)); // Resolve's keyword
    else if (opts.domainMin && (opts.domainMin[0] !== 0 || opts.domainMax[0] !== 1)) {
      lines.push('DOMAIN_MIN ' + opts.domainMin.join(' ')); lines.push('DOMAIN_MAX ' + opts.domainMax.join(' '));
    }
    for (let i = 0; i < n; i++) lines.push(fmt(cols[0][i], d) + ' ' + fmt(cols[1][i], d) + ' ' + fmt(cols[2][i], d));
    return lines.join(eol) + eol;
  }

  const api = { parseCube, writeCube, grayAxis, makePchip, reduceCurves, buildDeltaTable, deltaAt, applyDeltas, dataRange, linToCineon, linToLogC3, crc32, zipOne, identityLut, curvesTo1D, checkInvertible, pava, projectStrict, makeInvertible, invert1D, write1D, roundTrip, envelope, invertibleFix, invertibleCurves, extended1D, chainError, neutralizeTrilinear, trilinearGreyTint, smoothSlope };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.LutCore = api;
})(this);
