/* GT7 分彎分析核心：讀錄製檔、切圈、對齊、切彎、比較。
   只有計算，不碰畫面；之後板子的 C++ 版照同一套規則改寫。
   封包欄位與解密方式同 ../錄製程式/gt7_packet.py。 */
const Corner = (() => {
  'use strict';
  const STEP = 2;                       // 每 2 公尺取一點
  const RULE = {
    dip: 12,                            // 車速降幅、升幅都超過 12 km/h 才算一個彎
    lead: 60,                           // 彎從煞車點前 60 m 開始算
    tail: 200,                          // 全油門後 200 m 內的差距仍算這個彎造成
    merge: 50,                          // 兩個低點相距 50 m 內是同一個彎抖了一下
    straight: 300,                      // 剩下超過 300 m 才獨立成直線
    brakeOn: 10, fullOn: 95,            // 煞車／油門的門檻（%）
  };

  /* ---------- 讀錄製檔 ---------- */
  const IV = { 296: 0xDEADBEAF, 316: 0xDEADBEEF, 344: 0x55FABB4F, 368: 0xDEADBEEF };
  const words = s => { const b = new TextEncoder().encode(s); return new Uint32Array(b.buffer.slice(0, b.length & ~3)); };
  const KEY = words('Simulator Interface Packet GT7 ver 0.0'.slice(0, 32));
  const SIG = words('expand 32-byte k');
  const QR = [[4, 0, 12, 8], [9, 5, 1, 13], [14, 10, 6, 2], [3, 15, 11, 7], [1, 0, 3, 2], [6, 5, 4, 7], [11, 10, 9, 8], [12, 15, 14, 13]];

  function decrypt(raw) {               // raw：Uint8Array，直接改寫；成功回傳 true
    const mask = IV[raw.length];
    if (!mask) return false;
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.length);
    const seed = dv.getUint32(64, true);
    const st = new Uint32Array(16), x = new Uint32Array(16);
    st.set([SIG[0], KEY[0], KEY[1], KEY[2], KEY[3], SIG[1], (seed ^ mask) >>> 0, seed, 0, 0, SIG[2], KEY[4], KEY[5], KEY[6], KEY[7], SIG[3]]);
    for (let off = 0; off < raw.length; off += 64, st[8]++) {
      x.set(st);
      for (let r = 0; r < 10; r++) {
        for (const [a, b, c, d] of QR) {   // a←b,c  d←a,b  e←d,a  b←e,d
          let v = (x[b] + x[c]) | 0; x[a] ^= (v << 7) | (v >>> 25);
          v = (x[a] + x[b]) | 0; x[d] ^= (v << 9) | (v >>> 23);
          v = (x[d] + x[a]) | 0; x[c] ^= (v << 13) | (v >>> 19);
          v = (x[c] + x[d]) | 0; x[b] ^= (v << 18) | (v >>> 14);
        }
      }
      for (let i = 0; i < 16 && off + i * 4 < raw.length; i++) {
        const p = off + i * 4;
        dv.setUint32(p, (dv.getUint32(p, true) ^ (x[i] + st[i])) >>> 0, true);
      }
    }
    return dv.getUint32(0, true) === 0x47375330;
  }

  function parseFile(buffer) {
    const all = new Uint8Array(buffer.slice(0)), dv = new DataView(all.buffer), dec = new TextDecoder();
    const line = from => all.indexOf(10, from);
    const a = line(0), b = line(a + 1);
    if (dec.decode(all.subarray(0, a)) !== 'GT7REC1') throw new Error('這不是 GT7 錄製檔');
    const rows = []; let bad = 0;
    for (let p = b + 1; p + 10 <= all.length;) {
      const n = dv.getUint16(p + 8, true), q = p + 10;
      if (q + n > all.length) break;
      const raw = all.subarray(q, q + n);
      if (n === 368 && decrypt(raw)) {
        rows.push({
          at: q, x: dv.getFloat32(q + 4, true), z: dv.getFloat32(q + 12, true), v: dv.getFloat32(q + 76, true) * 3.6,
          id: dv.getInt32(q + 112, true), lap: dv.getInt16(q + 116, true), last: dv.getInt32(q + 124, true),
          flags: dv.getUint16(q + 142, true), brk: all[q + 146] / 2.55,
          thr: all[q + 316] / 2.55,     // 濾波後的油門：不含降檔時車子自動補油
          car: dv.getInt32(q + 292, true), ms: dv.getInt32(q + 348, true),
        });
      } else bad++;
      p = q + n;
    }
    return { info: JSON.parse(dec.decode(all.subarray(a + 1, b))), rows, bad, data: dv };   // data＋row.at：要讀其他欄位時用
  }

  /* ---------- 切圈：跳過暫停與載入，只留從頭到尾都有錄到的圈 ---------- */
  function splitLaps(allRows) {
    const rows = allRows.filter(r => !(r.flags & 6));
    const cuts = [0];
    for (let i = 1; i < rows.length; i++) if (rows[i].lap !== rows[i - 1].lap) cuts.push(i);
    const laps = [];
    for (let n = 0; n + 1 < cuts.length; n++) {
      const s = cuts[n], e = cuts[n + 1], lap = rows[s].lap;
      if (!(n > 0 || (rows[s].ms >= 0 && rows[s].ms < 1000)) || lap < 1 || rows[e].lap !== lap + 1) continue;
      const ms = rows[Math.min(e + 6, rows.length - 1)].last;
      // 換圈瞬間的第一包，圈時間可能還停在上一圈
      const own = rows.slice(s, e).filter((r, i) => !(i < 5 && r.ms > ms / 2));
      if (ms > 0 && own.length > 100) laps.push({ lap, ms, car: own[0].car, rows: own });
    }
    return laps;
  }

  /* ---------- 對齊：每一點投影到參考圈的路線上 ---------- */
  function pathOf(lap) {
    const x = lap.rows.map(r => r.x), z = lap.rows.map(r => r.z), s = [0];
    for (let i = 1; i < x.length; i++) s.push(s[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]));
    return { x, z, s, len: s[s.length - 1] };
  }

  function toGrid(lap, path) {
    const S = [0], T = [0], src = [lap.rows[0]];
    let j = 0, off = 0;
    for (const r of lap.rows) {
      // 只在目前位置附近找，避免對到旁邊平行或交叉的路段
      let best = Infinity, bk = j, bs = 0;
      for (let k = Math.max(0, j - 30), to = Math.min(path.x.length - 1, j + 90); k < to; k++) {
        const dx = path.x[k + 1] - path.x[k], dz = path.z[k + 1] - path.z[k], n = dx * dx + dz * dz;
        const u = n ? Math.max(0, Math.min(1, ((r.x - path.x[k]) * dx + (r.z - path.z[k]) * dz) / n)) : 0;
        const e = Math.hypot(r.x - path.x[k] - u * dx, r.z - path.z[k] - u * dz);
        if (e < best) { best = e; bk = k; bs = path.s[k] + u * (path.s[k + 1] - path.s[k]); }
      }
      j = bk; off = Math.max(off, best);
      if (bs > S[S.length - 1] && bs < path.len) { S.push(bs); T.push(r.ms); src.push(r); }
    }
    const end = S[S.length - 1];
    S.push(path.len); T.push(lap.ms); src.push(lap.rows[lap.rows.length - 1]);
    const n = Math.floor(path.len / STEP) + 1, g = { lap: lap.lap, ms: lap.ms, off, end, t: [], v: [], thr: [], brk: [] };
    for (let i = 0, k = 1; i < n; i++) {
      const s = i * STEP;
      while (k < S.length - 1 && S[k] < s) k++;
      const w = Math.max(0, Math.min(1, (s - S[k - 1]) / (S[k] - S[k - 1] || 1))), a = src[k - 1], b = src[k];
      g.t.push(T[k - 1] + w * (T[k] - T[k - 1]));
      for (const f of ['v', 'thr', 'brk']) g[f].push(a[f] + w * (b[f] - a[f]));
    }
    return g;
  }

  const timeAt = (g, s, len) => {
    if (s <= 0) return 0;
    if (s >= len) return g.ms;
    const i = Math.min(Math.floor(s / STEP), g.t.length - 2), w = s / STEP - i;
    return g.t[i] + w * (g.t[i + 1] - g.t[i]);
  };
  const gap = (g, ref, a, b, len) => (timeAt(g, b, len) - timeAt(g, a, len) - timeAt(ref, b, len) + timeAt(ref, a, len)) / 1000;

  /* ---------- 切彎：從參考圈的車速找出每個低點 ---------- */
  // 認得的賽道用固定彎道表，彎號才不會隨參考圈改變（板子用同一份表）
  function known(path) {
    for (const t of typeof CORNER_TRACKS === 'undefined' ? [] : CORNER_TRACKS) {
      if (Math.abs(path.len - t.len) > t.len * 0.03) continue;
      let from = 0; const at = [];
      for (const [x, z] of t.corners) {
        let e = Infinity, k = from;
        for (let i = from; i < path.x.length; i++) { const q = Math.hypot(path.x[i] - x, path.z[i] - z); if (q < e) { e = q; k = i; } }
        if (e > 20) break;
        at.push(Math.round(path.s[k] / STEP)); from = k + 1;
      }
      if (at.length === t.corners.length) return at;
    }
    return null;
  }
  function findDips(v) {
    const apex = [];
    let hi = v[0], lo = Infinity, at = 0, down = false;
    for (let i = 1; i < v.length; i++) {
      if (!down) { hi = Math.max(hi, v[i]); if (v[i] < hi - RULE.dip) { down = true; lo = v[i]; at = i; } }
      else if (v[i] < lo) { lo = v[i]; at = i; }
      else if (v[i] > lo + RULE.dip) { const p = apex.length - 1; if (p >= 0 && (at - apex[p]) * STEP < RULE.merge) { if (v[at] < v[apex[p]]) apex[p] = at; } else apex.push(at); down = false; hi = v[i]; }
    }
    return apex;
  }
  function findSections(ref, len, path) {
    const v = ref.v, apex = known(path) || findDips(v);
    const corners = apex.map((a, n) => {
      const from = n ? apex[n - 1] + 5 : 0, to = n + 1 < apex.length ? apex[n + 1] : v.length - 1;
      let b = from; while (b < a && ref.brk[b] < RULE.brakeOn) b++;
      return { apex: a, from, brake: b, full: fullThrottle(ref, a, to) ?? a };
    });
    const out = [];
    let pos = 0;
    corners.forEach((c, n) => {
      const next = corners[n + 1];
      const start = n && pos < c.brake * STEP - RULE.lead ? c.brake * STEP - RULE.lead : pos;
      if (start - pos >= RULE.straight) out.push({ type: 'straight', a: pos, b: start });
      else if (start > pos && out.length) out[out.length - 1].b = start;
      const limit = next ? Math.max((c.apex + 5) * STEP, next.brake * STEP - RULE.lead) : len;
      const stop = Math.min(c.full * STEP + RULE.tail, limit);
      out.push({ type: 'corner', no: n + 1, a: n ? start : 0, b: stop, apex: c.apex * STEP, from: c.from * STEP, brake: c.brake * STEP });
      pos = stop;
    });
    if (len - pos >= RULE.straight) out.push({ type: 'straight', a: pos, b: len });
    else out[out.length - 1].b = len;
    return out;
  }

  function fullThrottle(g, from, to) {  // 第一個「之後 20 m 都踩滿」的位置
    for (let i = from; i <= to; i++) {
      let ok = true;
      for (let k = i; k < Math.min(i + 10, g.thr.length); k++) if (g.thr[k] < RULE.fullOn) { ok = false; break; }
      if (ok) return i;
    }
    return null;
  }

  function measure(g, c) {
    const a = Math.max(c.from, c.brake - 150) / STEP | 0, stop = Math.min(c.b / STEP | 0, g.v.length - 1);
    let at = c.brake / STEP | 0;
    for (let i = at; i <= Math.min(stop, (c.apex + 80) / STEP); i++) if (g.v[i] < g.v[at]) at = i;
    // 踩最重的那一腳才算煞車，前面輕點一下不算；中斷不到 15 m 算同一腳
    let secs = 0, from = -1, last = -1, sum = 0, most = 0, main = null;
    for (let i = a; i <= at + 10 && i + 1 < g.t.length; i++) if (g.brk[i] >= RULE.brakeOn) {
      if (from < 0 || (i - last - 1) * STEP >= 15) { from = i; sum = 0; }
      last = i; sum += g.brk[i]; if (sum > most) { most = sum; main = [from, last]; }
      secs += (g.t[i + 1] - g.t[i]) / 1000;
    }
    let on = null, peak = 0, hard = null, gas = 0;
    if (main) {
      on = main[0]; const firm = g.brk.findIndex((b, i) => i >= main[0] && i <= main[1] && b >= 30);
      if (firm >= 0 && (firm - on) * STEP > 15) on = firm - 1;                  // 腳靠在踏板上不算
      for (let i = on; i <= main[1]; i++) {
        peak = Math.max(peak, g.brk[i]); if (hard === null && g.brk[i] >= 80) hard = (i - on) * STEP;
        if (g.brk[i] >= RULE.brakeOn && g.thr[i] >= 20) gas += (g.t[i + 1] - g.t[i]) / 1000;
      }
    }
    const full = fullThrottle(g, at, stop);
    return { brake: on === null ? null : on * STEP, peak, hard, gas, secs, min: g.v[at], minAt: at * STEP, full: full === null ? null : full * STEP };
  }

  /* 一個彎只講一個最主要的原因 */
  function reason(me, ref, loss) {
    if (loss <= 0.1) return { key: 'ok', text: loss < -0.1 ? '這裡比參考圈快，保持' : '跟參考圈差不多' };
    const slow = ref.min - me.min, longer = me.secs - ref.secs;
    const early = me.brake !== null && ref.brake !== null ? ref.brake - me.brake : 0;
    const late = me.full !== null && ref.full !== null ? me.full - ref.full : 0;
    const both = me.brake !== null && ref.brake !== null, weak = both && me.peak < Math.min(80, ref.peak - 10);   // 踩到 80% 就算夠重
    if (both && me.gas - ref.gas >= 0.8) return { key: 'gas', text: `煞車時油門沒放，多踩 ${(me.gas - ref.gas).toFixed(1)} 秒` };
    if (weak) return { key: 'harder', text: '煞車踩太輕，踩重一點' };
    if (slow >= 5 && longer >= 0.15) return { key: 'release', text: '煞太久，早點放開煞車' };
    if (slow >= 5) return { key: 'slow', text: '彎中太慢，可以多帶一點速度' };
    if (early >= 8) return { key: 'early', text: `煞太早，可以晚 ${Math.min(10, Math.round(early))} m` };       // 一次最多 10 m
    if (late >= 10) return { key: 'throttle', text: `補油太晚，慢了 ${Math.round(late)} m` };
    return { key: 'other', text: '差距小，原因不明顯' };
  }

  /* ---------- 總整理 ---------- */
  function analyse(myLaps, refLap, skip = []) {   // skip：切西瓜的圈，不算進理論最佳
    const path = pathOf(refLap), len = path.len, ref = toGrid(refLap, path);
    const sections = findSections(ref, len, path);
    const laps = myLaps.map(l => {
      const g = toGrid(l, path);
      const parts = sections.map(s => {
        const loss = gap(g, ref, s.a, s.b, len);
        if (s.type === 'straight') return { loss, inDiff: g.v[s.a / STEP | 0] - ref.v[s.a / STEP | 0], top: Math.max(...g.v.slice(s.a / STEP | 0, s.b / STEP | 0)) };
        const m = measure(g, s);
        return { loss, ...m, why: reason(m, measure(ref, s), loss) };
      });
      return { ...g, parts };
    });
    const refParts = sections.map(s => s.type === 'corner' ? measure(ref, s)
      : { top: Math.max(...ref.v.slice(s.a / STEP | 0, s.b / STEP | 0)) });
    // 理論最佳：每一段取自己最快的一次
    const good = laps.filter((l, i) => !skip[i]), own = sections.map(s => Math.min(...(good.length ? good : laps).map(l => timeAt(l, s.b, len) - timeAt(l, s.a, len))));
    // 本次重點：每一圈都賠、平均賠最多的彎
    let focus = -1, worst = 0;
    sections.forEach((s, i) => {
      if (s.type !== 'corner') return;
      const L = laps.map(l => l.parts[i].loss), avg = L.reduce((a, b) => a + b, 0) / L.length;
      if (Math.min(...L) > 0.1 && avg > worst) { worst = avg; focus = i; }
    });
    const xy = [];
    for (let i = 0, k = 1; i < ref.t.length; i++) {
      while (k < path.s.length - 1 && path.s[k] < i * STEP) k++;
      const w = (i * STEP - path.s[k - 1]) / (path.s[k] - path.s[k - 1] || 1);
      xy.push([path.x[k - 1] + w * (path.x[k] - path.x[k - 1]), path.z[k - 1] + w * (path.z[k] - path.z[k - 1])]);
    }
    return { step: STEP, len, sections, ref: { ...ref, parts: refParts }, laps, ideal: own.reduce((a, b) => a + b, 0), focus, xy };
  }

  /* ---------- 後端存的一圈（每 4 公尺一點，每點 12 bytes）轉成分析用的格式 ---------- */
  function fromStored(row) {
    const s = atob(row.data), dv = new DataView(Uint8Array.from(s, c => c.charCodeAt(0)).buffer), rows = [];
    for (let p = 0; p + 12 <= dv.byteLength; p += 12)
      rows.push({ x: dv.getInt16(p, true) / 2, z: dv.getInt16(p + 2, true) / 2, ms: dv.getFloat32(p + 4, true), v: (dv.getUint16(p + 8, true) & 32767) / 50, brk: dv.getUint8(p + 10) & 127, thr: dv.getUint8(p + 11) & 127, k: dv.getUint8(p + 10) >> 7 | dv.getUint8(p + 11) >> 7 << 1 | dv.getUint8(p + 9) >> 7 << 2 });   // k：路面，1 左輪在路緣石、2 右輪在路緣石、4 兩輪以上在草地（存在各欄沒用到的最高位元；舊的圈都是 0）
    return { id: row.id, lap: +row.lap, ms: +row.ms, car: +row.car, rows };
  }

  return { parseFile, splitLaps, analyse, pathOf, toGrid, gap, fromStored, STEP };
})();
