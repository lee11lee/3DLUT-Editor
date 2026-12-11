/* 3D grid operations: tetrahedral/trilinear lookup, input-space masks, roughness map,
   masked 3D smoothing, soft gamut compression, resampling. Pure functions, no DOM.
   Grid layout as in .cube: index = r + g*N + b*N*N (red fastest), 3 floats per point. */
(function (root) {
  'use strict';

  const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
  const ss = (a, b, x) => { if (b <= a) return x >= b ? 1 : 0; const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

  /* Look up one colour (inputs in grid units 0..1). out: array of 3. tri = trilinear, else tetrahedral. */
  function lookup(data, N, r, g, b, out, tri) {
    const M = N - 1;
    let pr = clamp01(r) * M, pg = clamp01(g) * M, pb = clamp01(b) * M;
    let ir = Math.min(M - 1, Math.floor(pr)), ig = Math.min(M - 1, Math.floor(pg)), ib = Math.min(M - 1, Math.floor(pb));
    const fr = pr - ir, fg = pg - ig, fb = pb - ib;
    const sR = 3, sG = 3 * N, sB = 3 * N * N;
    const o000 = ir * sR + ig * sG + ib * sB;
    const o100 = o000 + sR, o010 = o000 + sG, o001 = o000 + sB, o110 = o100 + sG, o101 = o100 + sB, o011 = o010 + sB, o111 = o110 + sB;
    for (let c = 0; c < 3; c++) {
      const c000 = data[o000 + c], c111 = data[o111 + c];
      let v;
      if (tri) {
        const c100 = data[o100 + c], c010 = data[o010 + c], c001 = data[o001 + c], c110 = data[o110 + c], c101 = data[o101 + c], c011 = data[o011 + c];
        const x00 = c000 + (c100 - c000) * fr, x10 = c010 + (c110 - c010) * fr, x01 = c001 + (c101 - c001) * fr, x11 = c011 + (c111 - c011) * fr;
        const y0 = x00 + (x10 - x00) * fg, y1 = x01 + (x11 - x01) * fg;
        v = y0 + (y1 - y0) * fb;
      } else if (fr >= fg) {
        if (fg >= fb) { const c100 = data[o100 + c], c110 = data[o110 + c]; v = c000 + fr * (c100 - c000) + fg * (c110 - c100) + fb * (c111 - c110); }
        else if (fr >= fb) { const c100 = data[o100 + c], c101 = data[o101 + c]; v = c000 + fr * (c100 - c000) + fb * (c101 - c100) + fg * (c111 - c101); }
        else { const c001 = data[o001 + c], c101 = data[o101 + c]; v = c000 + fb * (c001 - c000) + fr * (c101 - c001) + fg * (c111 - c101); }
      } else {
        if (fb >= fg) { const c001 = data[o001 + c], c011 = data[o011 + c]; v = c000 + fb * (c001 - c000) + fg * (c011 - c001) + fr * (c111 - c011); }
        else if (fb >= fr) { const c010 = data[o010 + c], c011 = data[o011 + c]; v = c000 + fg * (c010 - c000) + fb * (c011 - c010) + fr * (c111 - c011); }
        else { const c010 = data[o010 + c], c110 = data[o110 + c]; v = c000 + fg * (c010 - c000) + fr * (c110 - c010) + fb * (c111 - c110); }
      }
      out[c] = v;
    }
    return out;
  }

  /* Apply the LUT to n RGB triplets (Float32Array / Float64Array). */
  function applyPixels(data, N, src, tri) {
    const n = src.length / 3, out = new Float32Array(src.length), t = [0, 0, 0];
    for (let k = 0; k < n; k++) { const o = k * 3; lookup(data, N, src[o], src[o + 1], src[o + 2], t, tri); out[o] = t[0]; out[o + 1] = t[1]; out[o + 2] = t[2]; }
    return out;
  }

  /* HSV-style hue in degrees and chroma (max - min) of an RGB triplet. */
  function hueChroma(r, g, b) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), c = mx - mn;
    if (c <= 1e-12) return [0, 0];
    let h;
    if (mx === r) h = ((g - b) / c) % 6; else if (mx === g) h = (b - r) / c + 2; else h = (r - g) / c + 4;
    h *= 60; if (h < 0) h += 360;
    return [h, c];
  }

  /* Mask weight 0..1 per grid point, from the point's INPUT coordinate.
     opts: { tone: {lo, hi, soft} | null, hue: {centre, width, soft} | null, sat: {min, soft} | null, keepGrey: number (chroma width) | 0 } */
  function maskWeights(N, opts) {
    const n = N * N * N, w = new Float32Array(n), M = N - 1;
    const tone = opts.tone, hue = opts.hue, sat = opts.sat, kg = opts.keepGrey || 0;
    let k = 0;
    for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++, k++) {
      const R = r / M, G = g / M, B = b / M;
      let m = 1;
      if (tone) {
        const L = (R + G + B) / 3, s = tone.soft || 0;
        if (tone.lo > 0) m *= ss(tone.lo - s, tone.lo + s, L);
        if (tone.hi < 1) m *= 1 - ss(tone.hi - s, tone.hi + s, L);
      }
      if (hue || sat || kg) {
        const hc = hueChroma(R, G, B), c = hc[1];
        if (hue) {
          let d = Math.abs(hc[0] - hue.centre) % 360; if (d > 180) d = 360 - d;
          const half = hue.width / 2, s = hue.soft != null ? hue.soft : half * 0.5;
          m *= (1 - ss(half - s, half + s, d)) * ss(0, 0.04, c);
        }
        if (sat && sat.min > 0) { const s = sat.soft != null ? sat.soft : 0.05; m *= ss(sat.min - s, sat.min + s, c); }
        if (kg) m *= ss(0, kg, c);
      }
      w[k] = m;
    }
    return w;
  }

  /* Roughness: per grid point, largest over channels of the root of the summed squared second
     differences along R, G and B, in output units per (grid range)² — independent of grid size. */
  function roughness(data, N) {
    const n = N * N * N, out = new Float32Array(n), st = [3, 3 * N, 3 * N * N], M = N - 1, sc = M * M;
    let k = 0;
    for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++, k++) {
      const o = k * 3, pos = [r, g, b];
      let best = 0;
      for (let c = 0; c < 3; c++) {
        let s2 = 0;
        for (let a = 0; a < 3; a++) {
          if (pos[a] === 0 || pos[a] === M) continue;
          const d = data[o - st[a] + c] - 2 * data[o + c] + data[o + st[a] + c];
          s2 += d * d;
        }
        if (s2 > best) best = s2;
      }
      out[k] = Math.sqrt(best) * sc;
    }
    return out;
  }

  function percentile(arr, p) {
    const step = Math.max(1, Math.floor(arr.length / 20000)), s = [];
    for (let i = 0; i < arr.length; i += step) s.push(arr[i]);
    s.sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))] || 0;
  }

  /* One pass of the separable [1 2 1]/4 kernel along every axis. At the outer faces the point is
     pulled a quarter of the way toward the straight line through its two inner neighbours.
     Both keep linear ramps (and the identity LUT) exactly unchanged. smooth3D pins the 8 corners. */
  function blurPass(src, N, comps) {
    let a = src;
    const st = [comps, comps * N, comps * N * N];
    for (let ax = 0; ax < 3; ax++) {
      const s = st[ax], b = new Float64Array(src.length);
      for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const pos = ax === 0 ? x : ax === 1 ? y : z;
        const o = (x + y * N + z * N * N) * comps;
        for (let c = 0; c < comps; c++) {
          const v = a[o + c];
          if (pos === 0) { b[o + c] = v - 0.25 * (v - 2 * a[o + s + c] + a[o + 2 * s + c]); continue; }
          if (pos === N - 1) { b[o + c] = v - 0.25 * (v - 2 * a[o - s + c] + a[o - 2 * s + c]); continue; }
          b[o + c] = 0.25 * (a[o - s + c] + 2 * v + a[o + s + c]);
        }
      }
      a = b;
    }
    return a;
  }

  /* Masked 3D smoothing. opts: { strength 0..1, passes 1..8, mask Float32Array|null,
     rough: {lo, hi}|null (only where roughness is high: weight ramps from lo to hi), clamp [lo,hi]|null } */
  function smooth3D(data, N, opts) {
    let sm = data;
    const passes = Math.max(1, Math.round(opts.passes || 1));
    for (let i = 0; i < passes; i++) sm = blurPass(sm, N, 3);
    const n = N * N * N, w = new Float32Array(n), str = opts.strength == null ? 1 : opts.strength;
    let rw = null;
    if (opts.rough) {
      const R = roughness(data, N), raw = new Float64Array(n);
      for (let k = 0; k < n; k++) raw[k] = ss(opts.rough.lo, opts.rough.hi, R[k]);
      rw = blurPass(raw, N, 1); // soften the selection so it has no hard edges
      for (let k = 0; k < n; k++) rw[k] = Math.max(rw[k], raw[k]);
    }
    for (let k = 0; k < n; k++) w[k] = str * (opts.mask ? opts.mask[k] : 1) * (rw ? rw[k] : 1);
    const D = N - 1; // the 8 cube corners (black, white, primaries, secondaries) never move
    for (const r of [0, D]) for (const g of [0, D]) for (const b of [0, D]) w[r + g * N + b * N * N] = 0;
    const out = new Float64Array(data.length), cl = opts.clamp;
    for (let k = 0; k < n; k++) for (let c = 0; c < 3; c++) {
      const o = k * 3 + c; let v = data[o] + w[k] * (sm[o] - data[o]);
      if (cl) v = v < cl[0] ? cl[0] : v > cl[1] ? cl[1] : v;
      out[o] = v;
    }
    return { grid: out, weight: w };
  }

  /* Soft compression curve (as in the ACES reference gamut compression): identity up to t,
     then rolls off with slope 1 at t; s is chosen so that distance L lands exactly on m. */
  function compCurve(t, L, m, p) {
    if (!(m < L) || !(m > t)) return d => d;
    const f = (d, s) => { const y = (d - t) / s; return t + s * y / Math.pow(1 + Math.pow(y, p), 1 / p); };
    let lo = 1e-6, hi = 1e6;
    for (let i = 0; i < 200; i++) { const s = Math.sqrt(lo * hi); if (f(L, s) > m) hi = s; else lo = s; }
    const s = Math.sqrt(lo * hi);
    return d => d <= t ? d : f(d, s);
  }

  /* Gamut compression on the OUTPUT values: per channel distance from the achromatic axis
     d = (max - c) / max is softly compressed beyond 'threshold' so the largest distance in the
     LUT (at least 1 = a channel at 0) ends at 'maxSat'. Weighted per point by mask (input-dependent)
     and strength. Hue stays (channel order is preserved), the brightest channel is not touched. */
  function gamutCompress(data, N, opts) {
    const n = N * N * N, t = opts.threshold, p = opts.power || 1.2, str = opts.strength == null ? 1 : opts.strength;
    let L = 1;
    for (let k = 0; k < n; k++) {
      const o = k * 3, a = Math.max(data[o], data[o + 1], data[o + 2]);
      if (a > 1e-6) for (let c = 0; c < 3; c++) L = Math.max(L, (a - data[o + c]) / a);
    }
    const f = compCurve(t, L, opts.maxSat, p), out = new Float64Array(data.length), cl = opts.clamp;
    let changed = 0;
    for (let k = 0; k < n; k++) {
      const o = k * 3, a = Math.max(data[o], data[o + 1], data[o + 2]), w = str * (opts.mask ? opts.mask[k] : 1);
      for (let c = 0; c < 3; c++) {
        let v = data[o + c];
        if (a > 1e-6 && w > 0) { const d = (a - v) / a; if (d > t) { v = v + w * ((a - f(d) * a) - v); changed++; } }
        if (cl) v = v < cl[0] ? cl[0] : v > cl[1] ? cl[1] : v;
        out[o + c] = v;
      }
    }
    return { grid: out, maxDist: L, changed };
  }

  /* Resample an N³ grid to M³ through tetrahedral (default) or trilinear interpolation. */
  function resample(data, N, M, tri) {
    const out = new Float64Array(M * M * M * 3), t = [0, 0, 0], D = M - 1;
    let k = 0;
    for (let b = 0; b < M; b++) for (let g = 0; g < M; g++) for (let r = 0; r < M; r++, k++) {
      lookup(data, N, r / D, g / D, b / D, t, tri);
      out[k * 3] = t[0]; out[k * 3 + 1] = t[1]; out[k * 3 + 2] = t[2];
    }
    return out;
  }

  /* Per grid point of B (size NB): largest channel difference to A (size NA) at the same input. */
  function changeMap(A, NA, B, NB) {
    const n = NB * NB * NB, out = new Float32Array(n), t = [0, 0, 0], D = NB - 1;
    let k = 0, max = 0, sum = 0, cnt = 0;
    for (let b = 0; b < NB; b++) for (let g = 0; g < NB; g++) for (let r = 0; r < NB; r++, k++) {
      let a0, a1, a2;
      if (NA === NB) { a0 = A[k * 3]; a1 = A[k * 3 + 1]; a2 = A[k * 3 + 2]; }
      else { lookup(A, NA, r / D, g / D, b / D, t, false); a0 = t[0]; a1 = t[1]; a2 = t[2]; }
      const d = Math.max(Math.abs(B[k * 3] - a0), Math.abs(B[k * 3 + 1] - a1), Math.abs(B[k * 3 + 2] - a2));
      out[k] = d; if (d > max) max = d; sum += d; if (d > 5e-5) cnt++;
    }
    return { map: out, max, mean: sum / n, count: cnt };
  }

  /* Header for a new grid size: the LUT_3D_SIZE line is rewritten, everything else kept. */
  function headerWithSize(header, M) {
    let done = false;
    const h = header.map(l => { if (/^\s*LUT_3D_SIZE\b/i.test(l)) { done = true; return l.replace(/LUT_3D_SIZE\s+\d+/i, 'LUT_3D_SIZE ' + M); } return l; });
    if (!done) h.push('LUT_3D_SIZE ' + M);
    return h;
  }

  /* Test chart in input code values, w x h pixels: grey ramp on top, then hue x level at a fixed
     chroma, then hue x chroma at a fixed level. Returns Float32Array rgb. */
  function testChart(w, h, level, chroma) {
    const px = new Float32Array(w * h * 3), h0 = Math.round(h * 0.14), h1 = Math.round(h * 0.57);
    const hv = deg => { const x = (deg / 60) % 6, f = x - Math.floor(x), i = Math.floor(x);
      const v = [[1, f, 0], [1 - f, 1, 0], [0, 1, f], [0, 1 - f, 1], [f, 0, 1], [1, 0, 1 - f]][i]; const m = (v[0] + v[1] + v[2]) / 3; return [v[0] - m, v[1] - m, v[2] - m]; };
    const hues = []; for (let x = 0; x < w; x++) hues.push(hv(360 * x / w));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3; let r, g, b;
      if (y < h0) { r = g = b = x / (w - 1); }
      else if (y < h1) { const L = 1 - (y - h0) / (h1 - h0 - 1), v = hues[x]; r = L + chroma * v[0]; g = L + chroma * v[1]; b = L + chroma * v[2]; }
      else { const c = 1.5 * (1 - (y - h1) / (h - h1 - 1)), v = hues[x]; r = level + c * v[0]; g = level + c * v[1]; b = level + c * v[2]; }
      px[o] = clamp01(r); px[o + 1] = clamp01(g); px[o + 2] = clamp01(b);
    }
    return { px, rows: [h0, h1] };
  }

  const api = { lookup, applyPixels, hueChroma, maskWeights, roughness, percentile, blurPass, smooth3D, compCurve, gamutCompress, resample, changeMap, headerWithSize, testChart };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.GridCore = api;
})(this);
