const G = require('../grid-core.js'), C = require('../core.js');
const assert = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok', m); };
const maxd = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
const id33 = C.identityLut(33).data, id65 = C.identityLut(65).data;
const t = [0,0,0];
G.lookup(id33, 33, 0.123, 0.77, 0.5, t); assert(maxd(t, [0.123,0.77,0.5]) < 1e-12, 'tetra identity lookup');
G.lookup(id33, 33, 0.123, 0.77, 0.5, t, true); assert(maxd(t, [0.123,0.77,0.5]) < 1e-12, 'tri identity lookup');
assert(maxd(G.resample(id33, 33, 65), id65) < 1e-12, 'resample identity 33->65');
// nonlinear LUT
const N = 33, L = new Float64Array(N*N*N*3); let k=0;
for (let b=0;b<N;b++) for (let g=0;g<N;g++) for (let r=0;r<N;r++,k++){ const R=r/32,G1=g/32,B=b/32; L[k*3]=Math.pow(R,0.6)*0.9+0.05*G1; L[k*3+1]=Math.sin(G1*1.4)/Math.sin(1.4); L[k*3+2]=B*B*0.5+R*0.3+0.1*G1; }
const up = G.resample(L, 33, 65), back = G.resample(up, 65, 33);
assert(maxd(back, L) < 1e-12, 'resample 33->65->33 returns the grid points');
// tetra lookup at grid nodes exact
G.lookup(L, N, 5/32, 17/32, 30/32, t); const o=(5+17*N+30*N*N)*3; assert(maxd(t,[L[o],L[o+1],L[o+2]])<1e-12,'lookup exact at node');
// smoothing keeps identity
const s1 = G.smooth3D(id33, 33, { strength: 1, passes: 4 }); assert(maxd(s1.grid, id33) < 1e-12, 'smooth keeps identity');
// smoothing reduces roughness of a noisy lut
const noisy = Float64Array.from(L, v => v + (Math.random()-0.5)*0.01);
const r0 = G.roughness(noisy, N), s2 = G.smooth3D(noisy, N, { strength: 1, passes: 2 }), r1 = G.roughness(s2.grid, N);
assert(G.percentile(r1, 0.95) < 1.2 * G.percentile(G.roughness(L, N), 0.95), 'smooth reduces roughness p95 ' + G.percentile(r0,0.95).toFixed(2) + ' -> ' + G.percentile(r1,0.95).toFixed(2));
// corners unchanged
const c = (N*N*N-1)*3; assert(maxd(s2.grid.subarray(0,3), noisy.subarray(0,3))<1e-15 && maxd(s2.grid.subarray(c,c+3), noisy.subarray(c,c+3))<1e-15, 'corners fixed');
// mask: highlights only => shadows unchanged
const m = G.maskWeights(N, { tone: { lo: 0.7, hi: 1, soft: 0.05 } });
const s3 = G.smooth3D(noisy, N, { strength: 1, passes: 2, mask: m });
let shadowMax = 0; k=0; for (let b=0;b<N;b++) for (let g=0;g<N;g++) for (let r=0;r<N;r++,k++) if ((r+g+b)/96 < 0.6) for (let q=0;q<3;q++) shadowMax=Math.max(shadowMax,Math.abs(s3.grid[k*3+q]-noisy[k*3+q]));
assert(shadowMax === 0, 'highlight mask leaves shadows untouched');
// keep grey: diagonal untouched
const mg = G.maskWeights(N, { keepGrey: 2/32 }); const s4 = G.smooth3D(noisy, N, { strength:1, passes:2, mask: mg });
let dg=0; for (let i=0;i<N;i++){ const o=(i+i*N+i*N*N)*3; for(let q=0;q<3;q++) dg=Math.max(dg,Math.abs(s4.grid[o+q]-noisy[o+q])); } assert(dg===0,'keep grey axis');
// gamut compression
const f = G.compCurve(0.8, 1, 0.9, 1.2); assert(Math.abs(f(1)-0.9)<1e-6 && f(0.7)===0.7 && f(0.85)<0.85 && f(0.85)>0.8, 'comp curve shape');
let mono=true; for (let d=0.8; d<1; d+=0.001) if (f(d+0.001) < f(d)) mono=false; assert(mono,'comp curve monotone');
const gc = G.gamutCompress(L, N, { threshold: 0.7, maxSat: 0.85 });
let grey=0, maxD=0; k=0; for (let b=0;b<N;b++) for (let g=0;g<N;g++) for (let r=0;r<N;r++,k++){ const o=k*3,a=Math.max(gc.grid[o],gc.grid[o+1],gc.grid[o+2]); if(a>1e-6) for(let q=0;q<3;q++) maxD=Math.max(maxD,(a-gc.grid[o+q])/a); }
assert(maxD <= Math.min(0.85, gc.maxDist) + 1e-9, 'gamut max distance ' + maxD.toFixed(4) + ' (source ' + gc.maxDist.toFixed(3) + ')');
const gi = G.gamutCompress(id33, 33, { threshold: 0.7, maxSat: 0.85 }); let gd=0; for(let i=0;i<33;i++){const o=(i*(1+33+1089))*3; for(let q=0;q<3;q++) gd=Math.max(gd,Math.abs(gi.grid[o+q]-id33[o+q]));} assert(gd===0,'gamut keeps greys');
// header
assert(G.headerWithSize(['# x','LUT_3D_SIZE 33'], 65)[1] === 'LUT_3D_SIZE 65', 'header size');
// timing 65
const big = G.resample(L, 33, 65); let t0=Date.now(); G.smooth3D(big, 65, {strength:1,passes:3, rough:{lo:1,hi:3}}); console.log('smooth65 ms', Date.now()-t0);
t0=Date.now(); G.gamutCompress(big,65,{threshold:0.8,maxSat:0.9, mask: G.maskWeights(65,{tone:{lo:0.5,hi:1,soft:0.1}})}); console.log('gamut65+mask ms', Date.now()-t0);
t0=Date.now(); const ch=G.testChart(1000,600,0.45,0.3); G.applyPixels(big,65,ch.px); console.log('chart ms', Date.now()-t0);
console.log('clean p95', G.percentile(G.roughness(L,N),0.95).toFixed(2), 'p50 noisy/smoothed/clean', G.percentile(r0,0.5).toFixed(2), G.percentile(r1,0.5).toFixed(2), G.percentile(G.roughness(L,N),0.5).toFixed(2));
const s5 = G.smooth3D(noisy, N, { strength: 1, passes: 4 }); console.log('4 passes p95', G.percentile(G.roughness(s5.grid,N),0.95).toFixed(2), 'err vs clean', maxd(s5.grid,L).toFixed(4), 'noise', maxd(noisy,L).toFixed(4));
