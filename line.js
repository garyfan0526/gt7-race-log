/* 走線：同一個彎，你的路線和參考圈（PRO 或自己最快）差多少。只有計算，不碰畫面。
   方向一律以「彎內／彎外」表示：正數＝比參考圈靠彎內。路寬不知道，所以只跟參考圈比，不說離路邊多遠。 */
const Line = (() => {
  'use strict';
  const GRID = 4, STEP = 2;              // 圈資料每 4 m 一點；比較時每 2 m 一站
  const FIT = 3;                         // 前後各 3 點（12 m）做二次曲線，抵掉 0.5 m 的座標誤差

  /* 平滑後的路線：每點有位置、行進方向、彎曲程度 */
  function smooth(rows) {
    const S = [0]; for (let i = 1; i < rows.length; i++) S.push(S[i - 1] + Math.hypot(rows[i].x - rows[i - 1].x, rows[i].z - rows[i - 1].z));
    const n = Math.floor(S[S.length - 1] / GRID) + 1, X = [], Z = [], K = [];
    for (let i = 0, k = 1; i < n; i++) { while (k < S.length - 1 && S[k] < i * GRID) k++; const w = Math.min(1, (i * GRID - S[k - 1]) / (S[k] - S[k - 1] || 1)); X.push(rows[k - 1].x + w * (rows[k].x - rows[k - 1].x)); Z.push(rows[k - 1].z + w * (rows[k].z - rows[k - 1].z)); K.push(rows[k].k || 0); }
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - FIT), b = Math.min(n - 1, i + FIT), fit = A => { let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, y0 = 0, y1 = 0, y2 = 0; for (let k = a; k <= b; k++) { const t = (k - i) * GRID, y = A[k] - A[i]; s0++; s1 += t; s2 += t * t; s3 += t ** 3; s4 += t ** 4; y0 += y; y1 += y * t; y2 += y * t * t; } const D = s0 * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s2 * s3) + s2 * (s1 * s3 - s2 * s2), c0 = (y0 * (s2 * s4 - s3 * s3) - s1 * (y1 * s4 - y2 * s3) + s2 * (y1 * s3 - y2 * s2)) / D, c1 = (s0 * (y1 * s4 - y2 * s3) - y0 * (s1 * s4 - s2 * s3) + s2 * (s1 * y2 - s2 * y1)) / D, c2 = (s0 * (s2 * y2 - s3 * y1) - s1 * (s1 * y2 - s2 * y1) + y0 * (s1 * s3 - s2 * s2)) / D; return [A[i] + c0, c1, 2 * c2]; };
      const [x, dx, ddx] = fit(X), [z, dz, ddz] = fit(Z), v = Math.hypot(dx, dz);
      out.push({ x, z, dir: Math.atan2(dz, dx), bend: (dx * ddz - dz * ddx) / v ** 3, k: K[i] });
    }
    return out;
  }
  const turn = (a, b) => { let d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };
  const at = (P, s) => { const i = Math.max(0, Math.min(P.length - 2, Math.floor(s / GRID))), w = s / GRID - i, a = P[i], b = P[i + 1]; return { x: a.x + w * (b.x - a.x), z: a.z + w * (b.z - a.z), dir: a.dir + w * turn(b.dir, a.dir), bend: a.bend + w * (b.bend - a.bend) }; };

  /* 沿參考圈每 2 m 一站：這一圈在旁邊幾公尺（正＝右手系左側，之後再換成彎內外）、方向差幾度 */
  function follow(P, R) {
    const n = Math.floor((R.length - 1) * GRID / STEP) + 1, out = []; let j = 0, lost = false;
    for (let i = 0; i < n; i++) {
      const r = at(R, i * STEP), c = Math.cos(r.dir), s = Math.sin(r.dir); let best = null;
      // 跟丟之後（進出維修道、衝很遠）從預計的位置前後 160 m 重新找
      const m = Math.round(i * STEP / GRID), lo = lost ? Math.max(j - 6, m - 40) : j - 6, hi = lost ? m + 40 : j + 14;
      for (let k = Math.max(0, lo); k < Math.min(P.length - 1, hi); k++) {
        const a = (P[k].x - r.x) * c + (P[k].z - r.z) * s, b = (P[k + 1].x - r.x) * c + (P[k + 1].z - r.z) * s;
        if (a > 0 || b <= 0) continue;
        const w = -a / (b - a), x = P[k].x + w * (P[k + 1].x - P[k].x) - r.x, z = P[k].z + w * (P[k + 1].z - P[k].z) - r.z, d = z * c - x * s;
        if (!best || Math.abs(d) < Math.abs(best.d)) best = { d, s: (k + w) * GRID, k, turn: turn(P[k].dir + w * turn(P[k + 1].dir, P[k].dir), r.dir) * 180 / Math.PI };
      }
      if (best && Math.abs(best.d) < 40) { j = best.k; lost = false; out.push(best); } else { lost = true; out.push(null); }
    }
    return out;
  }

  /* 參考圈的這個彎：往哪邊彎、開始轉向／角度／彎心／出彎各在哪（離起點幾公尺） */
  function shape(R, c, nextIn) {
    let k = -1, m = 0; const lo = Math.max(1, Math.ceil(c.brake / GRID)), hi = Math.min(R.length - 2, (c.apex + 40) / GRID | 0);
    for (let i = lo; i <= hi; i++) if (Math.abs(R[i].bend) > m) { m = Math.abs(R[i].bend); k = i; }
    if (k < 0) return null;
    const side = Math.sign(R[k].bend), lim = Math.max(.25 * m, .004); let a = k, e = k;
    while (a > 1 && R[a - 1].bend * side >= lim) a--;
    while (e < R.length - 2 && R[e + 1].bend * side >= lim) e++;
    a = Math.max(0, a - 1); e++;
    const part = f => { const all = turn(R[e].dir, R[a].dir) * side * f; for (let i = a + 1; i <= e; i++) { const d0 = turn(R[i - 1].dir, R[a].dir) * side, d1 = turn(R[i].dir, R[a].dir) * side; if (d1 >= all) return (i - 1 + (all - d0) / (d1 - d0 || 1)) * GRID; } return e * GRID; };
    const start = part(.12), mid = part(.5); let out = Math.min(e * GRID + 25, (R.length - 2) * GRID);
    for (let i = e; i * GRID < out; i++) if (R[i].bend * side < -lim) { out = e * GRID; break; }   // 馬上接反方向的彎：彎與彎之間就是出彎點
    if (nextIn && out > nextIn) out = Math.max(e * GRID, nextIn);
    return { side, start, angle: (start + mid) / 2, apex: mid, out, startDir: at(R, start).dir, deg: turn(R[e].dir, R[a].dir) * side * 180 / Math.PI };
  }

  /* 一圈在這個彎：offset 正＝比參考圈靠彎內；angle 正＝車頭比參考圈多朝彎內；early 正＝比參考圈早轉 */
  function measure(P, F, q) {
    const f = s => F[Math.min(F.length - 1, Math.round(s / STEP))], off = s => f(s) ? f(s).d * q.side : null;
    const A = f(q.start), M = f(q.apex); let early = null;
    if (A && M) for (let i = Math.min(P.length - 2, Math.ceil(M.s / GRID)); i > Math.max(1, (A.s - 60) / GRID); i--) {
      const d0 = turn(P[i - 1].dir, q.startDir) * q.side, d1 = turn(P[i].dir, q.startDir) * q.side;
      if (d0 < 0 && d1 >= 0) { const own = (i - 1 - d0 / (d1 - d0)) * GRID, n = F.findIndex(x => x && x.s >= own), b = F[n - 1]; if (b) early = q.start - (n - (F[n].s - own) / (F[n].s - b.s || 1)) * STEP; break; }
    }
    const g = f(q.angle), wide = Math.max(...[q.start, q.apex, q.out].map(s => Math.abs(off(s) ?? 99)));
    return { entry: off(q.start), early, angle: g ? g.turn * q.side : null, apex: off(q.apex), out: off(q.out), lost: wide > 8 };
  }

  /* 切西瓜：過彎時離參考圈（PRO）的路線超過 8 m，反而快 0.3 秒以上。開到外面只會變慢，不會被算進來。回傳彎號 */
  function cut(F, sections, parts) {
    return sections.filter((c, n) => {
      if (c.type !== 'corner' || parts[n].loss > -.3) return false;
      for (let i = Math.ceil(Math.max(0, c.brake - 20) / STEP); i <= Math.min(F.length - 1, Math.min(c.b, c.apex + 120) / STEP); i++) if (!F[i] || Math.abs(F[i].d) > 8) return true;
      return false;
    }).map(c => c.no);
  }

  /* 路緣石：這一圈在參考圈的每一站壓到什麼（1 左輪、2 右輪、4 草地） */
  const hasKerb = P => P.some(p => p.k);
  const kerbs = (P, F) => F.map(f => f ? P[Math.min(P.length - 1, Math.round(f.s / GRID))].k : 0);
  function kerbText(K, q, a, b) {
    const sum = new Map(), add = (k, n) => sum.set(k, (sum.get(k) || 0) + n);
    for (let i = Math.ceil(a / STEP); i <= Math.floor(b / STEP); i++) {
      const s = i * STEP, part = s < q.start ? '入彎' : s < (q.apex + q.out) / 2 ? '彎心' : '出彎', k = K[i] || 0;
      for (const [bit, d] of [[1, -1], [2, 1]]) if (k & bit) add(part + (d * q.side > 0 ? '內側' : '外側'), STEP);
      if (k & 4) add('草地', STEP);
    }
    return [...sum].filter(([, n]) => n >= 6).map(([k, n]) => `${k} ${n} m`).join('、') || '沒壓到';
  }

  /* 一個彎只講一件事。沒有比較慢就不叫你改 */
  function verdict(m, loss) {
    const n = v => Math.abs(v).toFixed(1);
    if (m.lost) return { key: 'lost', text: '這一圈開太遠了，不看走線', brief: '開太遠，不列入' };
    const same = Math.abs(m.entry) < 1.5 && Math.abs(m.apex) < 1.5 && Math.abs(m.out) < 2;
    if (loss <= .1) return same ? { key: 'ok', text: '走線跟參考圈差不多，保持', brief: '差不多' } : { key: 'ok', text: '走線不一樣，但沒有比較慢，保持', brief: '不同但不慢' };
    if (m.apex <= -1.5) {
      if (m.early !== null && m.early <= -6) return { key: 'late', text: `太晚轉（晚 ${Math.round(-m.early)} m），彎心差 ${n(m.apex)} m 沒切到`, brief: `晚轉 ${Math.round(-m.early)} m` };
      if (m.angle <= -4) return { key: 'angle', text: `進彎轉得不夠（少 ${Math.round(-m.angle)}°），彎心差 ${n(m.apex)} m 沒切到`, brief: `少轉 ${Math.round(-m.angle)}°` };
      return { key: 'wide', text: `彎中往外跑，彎心差 ${n(m.apex)} m 沒切到`, brief: `彎心外側 ${n(m.apex)} m` };
    }
    if (m.apex >= 1.5) return { key: 'tight', text: `太早切進彎內，彎心比參考圈靠內 ${n(m.apex)} m`, brief: `彎心內側 ${n(m.apex)} m` };
    if (m.out >= 2) return { key: 'out', text: `出彎沒放到外側，還有 ${n(m.out)} m 可以用`, brief: `出彎少用 ${n(m.out)} m` };
    if (m.out <= -2.5) return { key: 'run', text: `出彎往外跑，比參考圈靠外 ${n(m.out)} m`, brief: `出彎外側 ${n(m.out)} m` };
    if (m.entry >= 1.5) return { key: 'entry', text: `入彎太靠內 ${n(m.entry)} m，先往外站再轉`, brief: `入彎內側 ${n(m.entry)} m` };
    return { key: 'other', text: '走線差不多，慢在煞車或油門', brief: '走線沒問題，看煞車油門' };
  }
  return { smooth, follow, at, turn, shape, measure, verdict, cut, hasKerb, kerbs, kerbText, GRID, STEP };
})();
