/* 賽道工程室：看每一圈、每個彎跟 PRO（或自己最快圈）差在哪。
   自己建立首頁入口和畫面，現有的 app.js、style.css 都不用改。
   圈資料由儀表板上傳到後端（lapList／lapGet／lapSet），計算在 corner.js，彎道表在 corner-tracks.js。 */
const Room = (() => {
'use strict';
const TYRES = [['RH', '硬胎'], ['RM', '中性胎'], ['RS', '軟胎'], ['IM', '半雨胎'], ['W', '全雨胎'], ['SH', '運動硬胎'], ['SM', '運動中性胎'], ['SS', '運動軟胎'], ['CH', '舒適硬胎'], ['CM', '舒適中性胎'], ['CS', '舒適軟胎']];
const PLACES = { 'gilles-villeneuve': [['聖勞倫斯河', 640, 330, -20], ['奧林匹克划船池', -330, -128, -13]] };   // 地名：文字、位置（公尺）、角度
const gt = ms => `${Math.floor(ms / 60000)}'${(ms % 60000 / 1000).toFixed(3).padStart(6, '0')}`;
const sg = (x, n = 2) => (x >= .005 ? '+' : x <= -.005 ? '−' : '') + Math.abs(x).toFixed(n);
const tone = d => d > .5 ? 'bad' : d > .1 ? 'bad2' : d < -.1 ? 'good' : 'flat';
const hue = p => p.cut ? 'flat' : tone(p.loss);  // 切西瓜的彎不標快慢的顏色
const phone = () => innerWidth <= 760;
const refName = () => versus === 'pro' ? 'PRO' : '最快圈';
const why = p => p.why.text.replaceAll('參考圈', refName());
// 清單用具體數字，不重複同一句話
const brief = (p, r) => p.cut ? '切西瓜，不算' : p.why.key === 'release' ? `多煞 ${(p.secs - r.secs).toFixed(1)} 秒，彎中太慢` : p.why.key === 'ok' ? (p.loss < -.1 ? `比 ${refName()} 快，保持` : '差不多') : why(p);

const full = new Map();                        // 已經讀過的整圈資料，不重複下載
let list = null, now = null, A = null;         // 所有圈的清單、目前選的那一場、分析結果
let lap = 0, sel = 0, versus = 'pro';

/* ---------- 資料 ---------- */
// 遊戲不傳賽道名稱：用每一場第一圈的路線形狀認賽道（比位置也比方向，正向、反向、不同配置才分得開）
let tracks = [];                               // 有圈資料的賽道
const KEEP = 'gt7room.shapes', N = 120;        // 形狀縮成 120 點，存在瀏覽器裡，不用每次重新下載
let shapes = {}; try { shapes = JSON.parse(localStorage.getItem(KEEP)) || {}; } catch (e) { /* 重新下載就好 */ }
const groupOf = l => [l.session, l.car, l.who].join('/');
const shrink = rows => Array.from({ length: N }, (_, i) => rows[Math.round(i * (rows.length - 1) / (N - 1))]).map(p => [Math.round(p.x), Math.round(p.z)]);
function nearest(b, x, z) { let e = Infinity, k = 0; for (let i = 0; i < b.length - 1; i++) { const [ax, az] = b[i], dx = b[i + 1][0] - ax, dz = b[i + 1][1] - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1))), q = Math.hypot(x - ax - t * dx, z - az - t * dz); if (q < e) { e = q; k = i; } } return [e, k]; }
function sameTrack(a, b) {
  let turn = 0;
  for (const [p, q] of [[a, b], [b, a]]) for (let i = 1; i < N - 1; i += 3) {
    const [e, k] = nearest(q, ...p[i]); if (e > 60) return false;
    turn += Math.sign((p[i + 1][0] - p[i - 1][0]) * (q[k + 1][0] - q[k][0]) + (p[i + 1][1] - p[i - 1][1]) * (q[k + 1][1] - q[k][1]));
  }
  return turn > 0;
}
// 彎道表裡的賽道：每個彎都經過，而且順序一樣
function inTable(sh, len) {
  return CORNER_TRACKS.find(t => { if (Math.abs(len - t.len) > t.len * .03) return false; let last = -1; return t.corners.every(([x, z]) => { const [e, k] = nearest(sh, x, z), ok = e < 40 && k >= last; last = k; return ok; }); });
}
function nameTrack(t) {
  const note = t.laps.map(l => /^T:([^|]+)\|(.*)$/.exec(l.note || '')).find(Boolean), id = t.table ? t.table.id : note && note[1], base = allTracks().find(x => x.id === id);
  Object.assign(t, { geo: base ? id : '', cc: base ? base.cc : '', country: base ? base.country : '', name: base ? base.zh : '未命名賽道', en: base ? base.en : `${(t.len / 1000).toFixed(2)} km`, layout: '' });
  if (base && note && note[2] && note[2] !== base.zh) t.layout = note[2].replace(base.zh, '').replace(/^[\s\-：:]+/, '') || note[2];
  t.key = base ? `${id}|${t.layout}` : t.id;
}
const fastest = a => a.reduce((x, y) => !x || y.ms < x.ms ? y : x, null);
async function loadList() {
  const rows = (await Api.post('lapList')).laps;
  const all = rows.map(r => ({ ...r, lap: +r.lap, ms: +r.ms, car: +r.car, len: +r.len, stop: +r.stop })), groups = new Map();
  all.forEach(l => { const k = groupOf(l); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(l); });
  const first = g => g.find(l => +l.flying) || g[0], miss = [...groups].filter(([k]) => !shapes[k]);
  if (miss.length) await fetchLaps(miss.map(([, g]) => first(g)));
  const keep = {}, found = [];
  for (const [k, g] of groups) {
    const l = first(g), sh = keep[k] = shapes[k] || shrink(full.get(l.id).rows);
    let t = found.find(t => Math.abs(t.len - l.len) < t.len * .05 && sameTrack(t.shape, sh));
    if (!t) found.push(t = { id: `new-${Math.round(l.len)}-${sh[0].join('-')}-${sh[2].join('-')}`, len: l.len, shape: sh, table: inTable(sh, l.len), laps: [] });
    g.forEach(l => { l.track = t; t.laps.push(l); });
  }
  shapes = keep; try { localStorage.setItem(KEEP, JSON.stringify(shapes)); } catch (e) { /* 存不下就下次再抓 */ }
  found.forEach(nameTrack); tracks = found; list = all;
  try { await settle(); } catch (e) { /* 判斷不了就先照原本的時間，下次再試 */ }
}
function sessions() {                          // 一場＝同一次開賽；最新的排最前面
  const by = new Map();
  list.filter(l => l.who !== 'PRO').forEach(l => { const k = l.session + '/' + l.track.id + '/' + l.car; if (!by.has(k)) by.set(k, { key: k, track: l.track, car: l.car, laps: [] }); by.get(k).laps.push(l); });
  const all = [...by.values()];
  all.forEach(s => { s.laps.sort((a, b) => a.lap - b.lap); s.at = new Date(s.laps[0].at); });
  return all.sort((a, b) => b.at - a.at);
}
// 進站（停 3 秒以上）或中間有圈沒存到，就分成新的一段，胎種各選各的
function stints(s) {
  const out = [];
  s.laps.forEach((l, i) => { if (!i || l.stop >= 3 || l.lap !== s.laps[i - 1].lap + 1) out.push([]); out[out.length - 1].push(l); });
  return out;
}
const same = s => l => l.track === s.track && l.car === s.car;
const proOf = s => fastest(list.filter(l => l.who === 'PRO').filter(same(s)));
const mineOf = s => fastest(clean(list.filter(l => l.who !== 'PRO').filter(same(s))));
// 切西瓜的圈不當最快圈。每一圈跟 PRO 比過一次就記在瀏覽器裡：圈的 id → [PRO 的 id, 切掉的彎號…]
const CUTS = 'gt7room.cuts';
let cuts = {}; try { cuts = JSON.parse(localStorage.getItem(CUTS)) || {}; } catch (e) { /* 重新判斷就好 */ }
const cutOf = l => cuts[l.id] ? cuts[l.id].slice(1) : [];
const clean = a => { const c = a.filter(l => !cutOf(l).length); return c.length ? c : a; };
async function judge(laps, pro) {
  const todo = laps.filter(l => !cuts[l.id] || cuts[l.id][0] !== pro.id); if (!todo.length) return;
  await fetchLaps([...todo, pro]);
  const ref = full.get(pro.id), R = Line.smooth(ref.rows), a = Corner.analyse(todo.map(l => full.get(l.id)), ref);
  todo.forEach((l, n) => { cuts[l.id] = [pro.id, ...Line.cut(Line.follow(Line.smooth(full.get(l.id).rows), R), a.sections, a.laps[n].parts)]; });
  try { localStorage.setItem(CUTS, JSON.stringify(cuts)); } catch (e) { /* 存不下就下次再算 */ }
}
// 每一場、每台車從最快的圈往下檢查，找到第一個沒切的就停，不用下載全部的圈
async function settle() {
  const have = new Set(list.map(l => String(l.id))); for (const id of Object.keys(cuts)) if (!have.has(id)) delete cuts[id];
  for (const s of sessions()) {
    const pro = proOf(s); if (!pro) continue;
    const walk = async a => { for (const l of [...a].sort((x, y) => x.ms - y.ms)) { await judge([l], pro); if (!cutOf(l).length) return; } };
    await walk(list.filter(l => l.who !== 'PRO').filter(same(s))); if (s === sessions()[0]) await walk(s.laps);
  }
}
async function fetchLaps(want) {
  const miss = want.filter(l => l && !full.has(l.id)).map(l => l.id), jobs = [];
  for (let i = 0; i < miss.length; i += 8) jobs.push(Api.post('lapGet', { ids: miss.slice(i, i + 8) }));
  (await Promise.all(jobs)).forEach(j => j.laps.forEach(l => full.set(l.id, Corner.fromStored(l))));
}
const loadScript = src => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.append(s); });

/* ---------- 開關與切換 ---------- */
const root = document.createElement('section');
root.className = 'screen hidden'; root.id = 'roomScreen';
root.innerHTML = `<div class="cs-left"><div class="cs-map" id="csMap"></div><div class="cs-dock" id="csDock"></div></div>
  <aside class="cs-panel"><div class="panel-head" id="csHead"></div><div class="cs-sum" id="csSum"></div><div class="cs-list" id="csList"></div></aside><div class="cs-tracks hidden" id="csTracks"></div><div class="cs-msg hidden" id="csMsg"></div>`;
$('#garageScreen').after(root);
const isOpen = () => !root.classList.contains('hidden');
function message(html) { const m = $('#csMsg'); m.innerHTML = html; m.classList.toggle('hidden', !html); }

async function open() {
  closePanel(); $('#homeScreen').classList.add('hidden'); root.classList.remove('hidden'); renderTopbar();
  if (!A) message('讀取圈資料…');
  try {
    if (!Api.remote()) return message('賽道工程室需要雲端模式，請到右上角設定填入後端網址和通關密碼。');
    if (typeof TRACK_MAPS === 'undefined') await loadScript('track-maps.js?v=50');
    await loadList();
    if (!list.length) return message('還沒有圈資料<small>接上儀表板跑完一場、回到主選單，圈就會自動傳上來。</small>');
    showTracks();
  } catch (e) { message(`讀取失敗：${esc(e.message)}<small>請檢查網路，或到右上角設定確認通關密碼。</small>`); }
}
async function choose(s) {
  $('#csTracks').classList.add('hidden'); root.classList.remove('picking');
  const pro = proOf(s), first = !now || now.key !== s.key;
  if (!pro) versus = 'me';
  if (first) message('讀取圈資料…');
  await fetchLaps([...s.laps, pro, mineOf(s)]);
  if (pro) await judge(s.laps, pro);
  clearTimeout(sure); sure = 0; now = s; if (first) lap = s.laps.indexOf(fastest(clean(s.laps)));
  analyse(first); message(''); render();
}
function analyse(pickCorner) {
  const ref = versus === 'pro' ? proOf(now) : mineOf(now);
  const cut = now.laps.map(cutOf);
  A = Corner.analyse(now.laps.map(l => full.get(l.id)), full.get(ref.id), cut.map(c => c.length));
  A.cut = cut; A.good = A.laps.filter((l, i) => !cut[i].length); if (!A.good.length) A.good = A.laps;
  A.laps.forEach((l, i) => l.parts.forEach((p, n) => { if (A.sections[n].type === 'corner' && cut[i].includes(A.sections[n].no)) { p.cut = true; p.why = { key: 'cut', text: '切西瓜，沒有照路線過彎，這一圈不算' }; } }));
  // 本次重點：一直在賠的彎。看「半數以上的圈至少賠多少」，不看平均，才不會被一兩次失誤帶走
  A.usual = A.sections.map((c, i) => A.good.map(l => l.parts[i].loss).sort((a, b) => b - a)[Math.ceil(A.good.length / 2) - 1]);
  A.focus = A.sections.reduce((f, c, i) => c.type === 'corner' && (f < 0 || A.usual[i] > A.usual[f]) ? i : f, -1);
  if (pickCorner || !A.sections[sel] || A.sections[sel].type !== 'corner') sel = A.focus;
}

function render() {
  const L = A.laps[lap];
  head(); summary(L);
  if (view === 'line' && linesOf().spots[sel]) detailLine(drawLine()); else { drawMap(L); detail(L); }
  listCorners(L);
  const on = (q, f) => root.querySelectorAll(q).forEach(f);
  on('[data-lap]', b => b.onclick = () => { lap = +b.dataset.lap; render(); });
  on('[data-sec]', b => b.onclick = () => { sel = +b.dataset.sec; render(); });
  on('[data-view]', b => b.onclick = () => { view = b.dataset.view; render(); });
  on('[data-vs]', b => b.onclick = () => { versus = b.dataset.vs; analyse(); render(); });
  on('[data-tyre]', b => b.onchange = () => setTyre(+b.dataset.tyre, b.value));
  $('#csPick').onchange = e => choose(sessions().find(s => s.key === e.target.value)).catch(er => toast('讀取失敗：' + er.message, 5000, 'err'));
  $('#csBack').onclick = showTracks;
  $('#csDel').onclick = e => askDelete(e.currentTarget);
}
async function setTyre(n, tyre) {
  const laps = stints(now)[n];
  try { await Api.post('lapSet', { ids: laps.map(l => l.id), tyre }); laps.forEach(l => { l.tyre = tyre; }); toast('胎種已儲存', 2000, 'ok'); }
  catch (e) { toast('胎種沒有存到：' + e.message, 5000, 'err'); }
  render();
}

// 刪除要按兩次：第一次變成確認，4 秒內再按才真的刪
let sure = 0;
async function askDelete(b) {
  if (!sure) { b.textContent = `確定刪 ${now.laps.length} 圈？`; b.classList.add('cs-sure'); sure = setTimeout(() => { sure = 0; if (b.isConnected) { b.textContent = '刪除這場'; b.classList.remove('cs-sure'); } }, 4000); return; }
  clearTimeout(sure); sure = 0; b.disabled = true;
  try { await Api.post('lapDelete', { ids: now.laps.map(l => l.id) }); toast('已刪除這場', 2500, 'ok'); const key = now.track.key; now = A = null; await loadList(); const rest = sessions().find(s => s.track.key === key); if (rest) await choose(rest); else if (list.length) showTracks(); else await open(); }
  catch (e) { toast('沒有刪掉：' + e.message, 5000, 'err'); b.disabled = false; }
}

/* ---------- 選賽道 ---------- */
function thumb(t) {
  const P = t.shape.map(([x, z]) => [z, -x]), X = P.map(p => p[0]), Y = P.map(p => p[1]), x0 = Math.min(...X), y0 = Math.min(...Y), w = Math.max(...X) - x0, h = Math.max(...Y) - y0, u = Math.max(w / 300, h / 118);
  const M = typeof TRACK_MAPS !== 'undefined' && TRACK_MAPS[t.geo], pts = P.map(p => p.join(',')).join(' '), pl = (n, c) => `<polyline points="${pts}" fill="none" stroke="${c}" stroke-width="${n * u}" stroke-linejoin="round" stroke-linecap="round"/>`;
  const a = Math.atan2(P[3][1] - P[0][1], P[3][0] - P[0][0]) * 180 / Math.PI;
  return `<svg viewBox="${x0 + w / 2 - 180 * u} ${y0 + h / 2 - 78 * u} ${360 * u} ${156 * u}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${M ? `<path class="land" d="${M.land}" fill-rule="evenodd"/><path class="green" d="${M.green}"/><path class="road" d="${M.roads}" stroke-width="${1.2 * u}"/>` : ''}${pl(7.4, M ? '#f2f4f7' : '#8b93a3')}${pl(5, '#0b0c0f')}${pl(1.8, '#ffb000')}<g transform="translate(${P[0]}) rotate(${a}) scale(${u})"><circle r="6.5" fill="#0b0c0f" stroke="#fff" stroke-width="1.6"/><path d="M-2-3.4L3.4 0L-2 3.4Z" fill="#fff"/></g></svg>`;
}
function showTracks() {
  const all = sessions(), last = t => Math.max(...t.laps.map(l => +new Date(l.at)));
  now = A = null; clearTimeout(sure); sure = 0; message('');
  const card = t => {
    const s = all.find(s => s.track === t), pros = t.laps.filter(l => l.who === 'PRO'), mine = s && mineOf(s), pro = s ? proOf(s) : fastest(pros), n = t.laps.length - pros.length, i = tracks.indexOf(t);
    const cell = (k, v, c = '') => `<div><small>${k}</small><b class="${c}">${v}</b></div>`, other = s && !pro && pros.length;
    return `<article class="ct ${s ? '' : 'ct-pro'}"><div class="ct-map cs-map ${typeof TRACK_MAPS !== 'undefined' && TRACK_MAPS[t.geo] ? '' : 'plain'}">${thumb(t)}${s ? '' : '<span class="ct-tag">還沒跑</span>'}</div>
      <div class="ct-b"><div class="ct-n">${flag(t.cc)}<div><h3>${s ? `<button type="button" data-track="${i}">${esc(t.name)}</button>` : esc(t.name)}</h3><span>${esc(t.layout || t.en)}</span></div>${t.table ? '' : `<button type="button" class="btn small ${t.geo ? '' : 'led'}" data-name="${i}">${t.geo ? '改名稱' : '選賽道名稱'}</button>`}</div>
      <div class="gkpi">${s ? cell('你的最快', gt(mine.ms), 'g') + cell('離 PRO', pro ? sg((mine.ms - pro.ms) / 1000, 3) : other ? '不同車' : '沒有 PRO', pro ? '' : 'no') + cell('圈數', n) : cell('PRO', gt(pro.ms), 'pro') + cell('你的最快', '跑完一場就能比', 'no')}</div>
      <div class="ct-f"><span>${esc(carName(s ? s.car : pro.car))}</span><span>${day(new Date(last(t)))}</span></div></div></article>`;
  };
  const box = $('#csTracks'), order = [...tracks].sort((a, b) => last(b) - last(a));
  box.innerHTML = `<div class="gov-h">RECORD ROOM</div><div class="gov-t">紀錄室</div>
  <div class="ct-g">${order.map(card).join('')}</div><div class="ghint">跑新賽道或存了新的 PRO，會自動出現在這裡</div>`;
  box.classList.remove('hidden'); root.classList.add('picking'); root.scrollTop = 0;
  box.querySelectorAll('[data-track]').forEach(b => b.onclick = () => choose(all.find(s => s.track === tracks[+b.dataset.track])).catch(e => { showTracks(); toast('讀取失敗：' + e.message, 5000, 'err'); }));
  box.querySelectorAll('[data-name]').forEach(b => b.onclick = () => askName(tracks[+b.dataset.name]));
}
// 新賽道選一次名稱，記在圈資料的備註欄；之後跑同一條會自動認得
const dialog = document.createElement('div');
dialog.className = 'modal hidden'; dialog.id = 'csName'; document.body.append(dialog);
function askName(t) {
  const groups = REGIONS.map(r => `<optgroup label="${esc(r.name)}">${allTracks().filter(x => x.region === r.id).map(x => `<option value="${esc(x.id)}" ${x.id === t.geo ? 'selected' : ''}>${esc(x.zh)}　${esc(x.en || '')}</option>`).join('')}</optgroup>`).join('');
  dialog.innerHTML = `<div class="modal-box" role="dialog" aria-label="選賽道名稱"><div class="modal-head"><h3>這是哪條賽道？</h3><button type="button" class="btn icon" id="cnX" aria-label="關閉">✕</button></div>
  <div class="ct-map cs-map plain">${thumb({ ...t, geo: '' })}</div><p class="cn-t">一圈 ${(t.len / 1000).toFixed(2)} km，白色箭頭是起點和行進方向。選一次就會記住。</p>
  <label class="cn-l">賽道<select id="cnTrack"><option value="">請選擇</option>${groups}</select></label><label class="cn-l">配置<select id="cnLayout" disabled></select></label>
  <div class="cn-b"><button type="button" class="btn" id="cnNo">取消</button><button type="button" class="btn led primary save" id="cnOk" disabled>儲存</button></div></div>`;
  const close = () => dialog.classList.add('hidden'), pick = $('#cnTrack'), lay = $('#cnLayout'), ok = $('#cnOk');
  const fill = () => { const x = allTracks().find(x => x.id === pick.value); lay.innerHTML = (x ? x.layouts : []).map(l => `<option ${t.layout && l[0].includes(t.layout) ? 'selected' : ''}>${esc(l[0])}</option>`).join(''); lay.disabled = !x || x.layouts.length < 2; ok.disabled = !x; };
  pick.onchange = fill; fill(); $('#cnX').onclick = $('#cnNo').onclick = close;
  ok.onclick = async () => {
    const seen = new Set(), laps = t.laps.filter(l => !seen.has(groupOf(l)) && seen.add(groupOf(l))), note = `T:${pick.value}|${lay.value}`; ok.disabled = true;
    try { await Api.post('lapSet', { ids: laps.map(l => l.id), note }); t.laps.forEach(l => { l.note = ''; }); laps.forEach(l => { l.note = note; }); nameTrack(t); close(); showTracks(); cardText(); toast('賽道名稱已儲存', 2000, 'ok'); }
    catch (e) { toast('名稱沒有存到：' + e.message, 5000, 'err'); ok.disabled = false; }
  };
  dialog.classList.remove('hidden');
}

/* ---------- 右側上半：場次、圈、對手、重點 ---------- */
const carName = id => { const c = CARS.find(c => c[0] === 'car' + id); return c ? c[2] : '車號 ' + id; };
const day = d => `${d.getMonth() + 1}/${d.getDate()} ${d.toTimeString().slice(0, 5)}`;
function head() {
  const t = now.track;
  $('#csHead').innerHTML = `<div class="panel-flag">${flag(t.cc)}</div><div class="panel-titles"><div class="panel-country">${t.country ? esc(t.country) + '　·　' : ''}${esc(carName(now.car))}</div><h2>${esc(t.name)}</h2><div class="panel-en">${esc(t.layout || t.en)}</div></div><button type="button" class="btn small cs-back" id="csBack">${ico('iBack')} 換賽道</button>`;
}
function summary(L) {
  const pro = proOf(now), mine = mineOf(now), S = stints(now), best = fastest(clean(now.laps)), f = A.focus, all = A.laps.map(l => l.parts[f]), top = A.laps.indexOf(A.good.reduce((a, l) => l.parts[f].min > a.parts[f].min ? l : a)), cut = A.cut[lap].length > 0;
  const here = sessions().filter(s => s.track === now.track), many = new Set(here.map(s => s.car)).size > 1;
  const tyre = n => `<select data-tyre="${n}" aria-label="胎種"><option value="">選胎種</option>${TYRES.map(([k, v]) => `<option value="${k}" ${S[n][0].tyre === k ? 'selected' : ''}>${v} ${k}</option>`).join('')}</select>`;
  const chip = l => { const i = now.laps.indexOf(l); return `<button type="button" data-lap="${i}" class="${i === lap ? 'on' : ''} ${l === best ? 'best' : ''} ${A.cut[i].length ? 'cut' : ''}" aria-pressed="${i === lap}" ${A.cut[i].length ? `title="彎 ${A.cut[i].join('、')} 切西瓜，這一圈不算"` : ''}><small>${l.lap}${A.cut[i].length ? ' <em>切</em>' : ''}</small>${A.cut[i].length ? `<s>${gt(l.ms)}</s>` : gt(l.ms)}</button>`; };
  const vs = (k, name, l) => l ? `<button type="button" data-vs="${k}" class="${versus === k ? 'on' : ''}" aria-pressed="${versus === k}">${name}<small>${gt(l.ms)}</small></button>` : '';
  const slow = A.usual[f] > .1, n = A.good.filter(l => l.parts[f].loss >= A.usual[f] - 1e-9).length;
  $('#csSum').innerHTML = `<div class="cs-pick"><select id="csPick" aria-label="選擇場次">${here.map(s => `<option value="${esc(s.key)}" ${s.key === now.key ? 'selected' : ''}>${day(s.at)}　${s.laps.length} 圈${many ? '　' + esc(carName(s.car)) : ''}</option>`).join('')}</select>${S.length === 1 ? tyre(0) : ''}<button type="button" class="btn small" id="csDel">刪除這場</button></div>
  <div class="cs-laps">${S.map((g, n) => (S.length > 1 ? `<div class="cs-stint"><span>${g[0].stop >= 3 ? '進站後' : `第 ${n + 1} 段`}　第 ${g[0].lap}${g.length > 1 ? '～' + g[g.length - 1].lap : ''} 圈</span>${tyre(n)}</div>` : '') + g.map(chip).join('')).join('')}</div>
  <div class="gmode" role="group" aria-label="跟誰比">${vs('pro', '跟 PRO 比', pro)}${vs('me', '跟自己最快比', mine)}</div>
  <div class="gkpi"><div class="${L.ms > A.ref.ms && !cut ? 'hot' : ''}"><small>${cut ? '切西瓜，不算' : '差距'}</small><b>${sg((L.ms - A.ref.ms) / 1000, 3) || '0'}</b></div><div><small><i class="dot" style="background:var(--me)"></i>第 ${L.lap} 圈</small><b>${gt(L.ms)}</b></div><div><small><i class="dot" style="background:var(--rf)"></i>${refName()}</small><b>${gt(A.ref.ms)}</b></div><div title="每個彎都取這場自己最快的一次"><small>理論最佳</small><b class="g">${gt(A.ideal)}</b></div></div>
  ${slow ? `<button type="button" class="gace" data-sec="${f}"><span class="lab">FOCUS</span><span class="ai"><span class="nm">彎 ${A.sections[f].no}　${why(all[lap].loss > .1 ? all[lap] : all.reduce((a, p) => p.loss > a.loss ? p : a))}</span><span class="mt" style="display:block">${A.good.length} 圈有 ${n} 圈賠 ${(Math.floor(A.usual[f] * 10) / 10).toFixed(1)} 秒以上，${top === lap ? '這圈是你這個彎最快的一次' : `先回到第 ${A.laps[top].lap} 圈的速度`}</span></span><span class="w">${Math.round(top === lap ? A.ref.parts[f].min : all[top].min)}<small>目標 km/h</small></span></button>` : ''}`;
}
// 同一個彎，這場每一圈差多少：看得出有沒有進步
function history() {
  return `<div class="cs-his"><span>這個彎每一圈</span>${A.laps.map((l, i) => { const p = l.parts[sel], d = p.loss; return `<button type="button" data-lap="${i}" class="${i === lap ? 'on' : ''}"><small>${l.lap}</small><b style="color:var(--${{ bad: 'bad', bad2: 'warm', good: 'good', flat: 'pale' }[hue(p)]})">${sg(d)}</b></button>`; }).join('')}</div>`;
}

/* ---------- 賽道圖 ---------- */
function drawMap(L) {
  const box = $('#csMap'), px = box.clientWidth, P = A.xy.map(([x, z]) => [z, -x]), X = P.map(p => p[0]), Y = P.map(p => p[1]), sm = phone();
  const x0 = Math.min(...X), y0 = Math.min(...Y), tw = Math.max(...X) - x0, th = Math.max(...Y) - y0, high = sm ? Math.max(300, Math.min(420, root.clientHeight * .62 - 62)) : root.clientHeight * .62;   // 直向的賽道不能太高，下面要留給車速圖
  const u = Math.max(sm ? tw / (px - 88) : (tw + 400) / px, th / (high - (sm ? 100 : 134)));   // u：1 px 等於幾公尺
  const vx = x0 - (px * u - tw) / 2, vy = y0 - (sm ? 58 : 62) * u, vw = px * u, vh = th + (sm ? 100 : 134) * u;
  const k = sm ? .85 : 1, cur = A.sections[sel], M = typeof TRACK_MAPS !== 'undefined' && TRACK_MAPS[now.track.geo];
  const legend = `<span><i style="background:var(--bad)"></i>慢超過 0.5 秒</span><span><i style="background:var(--bad2)"></i>慢 0.1～0.5 秒</span><span><i style="background:var(--good)"></i>比 ${refName()} 快</span><span><i style="background:var(--flat)"></i>差不多／直線</span>${sm ? '' : '<span><i style="background:var(--me);width:3px;height:12px;vertical-align:-1px"></i><i style="background:var(--rf);width:3px;height:12px;vertical-align:-1px;margin-left:-3px"></i>煞車點</span>'}${M ? `<a class="cs-cr" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">${M.credit}</a>` : ''}`;
  // 右上角的「整圈／走線」、左上角的指北針、下面的圖例會蓋住地圖，彎號不能放在那裡
  const block = [[vx + vw - 146 * u, vy, vx + vw, vy + 52 * u], [vx, vy, vx + 48 * u, vy + 48 * u], [vx, vy + vh - (sm ? 0 : legendHigh(box, legend) + 4) * u, vx + vw, vy + vh]];
  const seg = (a, b) => P.slice(a / A.step | 0, (b / A.step | 0) + 2).map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');
  const pl = (a, b, w, c, x = '') => `<polyline points="${seg(a, b)}" fill="none" stroke="${c}" stroke-width="${w * u}" stroke-linejoin="round" stroke-linecap="round" ${x}/>`;
  box.classList.toggle('plain', !M);
  // 底圖由下往上：陸地 → 綠地 → 小路 → 大路 → 建築 → 維修區通道
  let s = M ? `<path class="land-shadow" d="${M.land}" fill-rule="evenodd" transform="translate(${2.5 * u} ${3.5 * u})"/><path class="land" d="${M.land}" fill-rule="evenodd"/><path class="green" d="${M.green}"/><path class="small" d="${M.small}" stroke-width="${.8 * u}"/><path class="road" d="${M.roads}" stroke-width="${1.6 * u}"/><path class="build" d="${M.build}"/><path class="pit" d="${M.pit}" stroke-width="${1.8 * u}"/>` : '';
  // 賽道：陰影 → 白邊 → 路面 → 中間的快慢顏色
  s += pl(0, A.len, 10 * k, 'rgba(7,17,31,.35)') + pl(cur.a, cur.b, 12.5 * k, 'rgba(255,176,0,.38)') + pl(0, A.len, 7.4 * k, M ? '#f2f4f7' : '#8b93a3') + pl(cur.a, cur.b, 8 * k, '#ffb000') + pl(0, A.len, 5.8 * k, '#0b0c0f');
  A.sections.forEach((c, i) => { s += pl(c.a, c.b, 3.2 * k, `var(--${c.type === 'corner' ? hue(L.parts[i]) : 'flat'})`, c.type === 'corner' ? `data-sec="${i}"` : 'opacity=".6"'); });
  // 選到的彎：煞車點畫一條橫線（琥珀＝你，藍＝參考圈）
  const tick = (at, col, side) => { if (at === null) return; const n = at / A.step | 0, p = P[n], q = P[n + 2], d = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, nx = -(q[1] - p[1]) / d * side, ny = (q[0] - p[0]) / d * side;
    s += `<line x1="${p[0]}" y1="${p[1]}" x2="${p[0] + nx * 13 * u}" y2="${p[1] + ny * 13 * u}" stroke="#0b0c0f" stroke-width="${4.4 * u}" stroke-linecap="round"/><line x1="${p[0]}" y1="${p[1]}" x2="${p[0] + nx * 13 * u}" y2="${p[1] + ny * 13 * u}" stroke="${col}" stroke-width="${2.4 * u}" stroke-linecap="round"/>`; };
  if (!sm) { tick(A.ref.parts[sel].brake, 'var(--rf)', -1); tick(L.parts[sel].brake, 'var(--me)', 1); }
  A.sections.forEach((c, i) => { if (c.type === 'corner') s += pl(c.a, c.b, 26, 'transparent', `data-sec="${i}" pointer-events="stroke"`); });
  // 起點線（黑白格）與行進方向
  const o = P[0], q = P[6], ang = Math.atan2(q[1] - o[1], q[0] - o[0]) * 180 / Math.PI, g = 2.4 * u * k;
  let ck = ''; for (let r = 0; r < 6; r++) for (let c = 0; c < 2; c++) ck += `<rect x="${(c - 1) * g}" y="${(r - 3) * g}" width="${g}" height="${g}" fill="${(r + c) % 2 ? '#111' : '#fff'}"/>`;
  s += `<g transform="translate(${o[0]} ${o[1]}) rotate(${ang})">${ck}${sm ? '' : `<path d="M${11 * u} ${15 * u}h${11 * u}m${-4 * u} ${-4 * u}l${4 * u} ${4 * u}l${-4 * u} ${4 * u}" fill="none" stroke="#fff" stroke-width="${1.8 * u}" stroke-linecap="round" stroke-linejoin="round"/>`}</g>`;
  if (M && !sm) for (const [t, x, y, r] of PLACES[now.track.geo] || []) s += `<text class="place" style="font-size:${12.5 * u}px" text-anchor="middle" transform="translate(${x} ${y}) rotate(${r})">${t}</text>`;
  // 標籤：跟地區地圖一樣的深色小卡，自動找不壓到賽道、不互相重疊的位置
  const tight = sm || px < 560;   // 地圖太窄放不下秒數，只放數字
  const bw = (tight ? 27 : 82) * u, bh = (tight ? 25 : 28) * u, m = 7 * u, turns = A.sections.map((c, i) => ({ c, i })).filter(o => o.c.type === 'corner');
  const apexes = turns.map(o => P[o.c.apex / A.step | 0]), turn = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const cross = (a, b, c, d) => turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;
  // 每個彎先列出所有可能的位置和各自的扣分
  const spots = apexes.map(p => { const all = [];
    for (const dist of (tight ? [26, 34, 44, 58] : [42, 56, 72, 92])) for (let a = 0; a < 24; a++) {
      const cx = p[0] + Math.cos(a / 12 * Math.PI) * (dist + (tight ? 0 : 22 * Math.abs(Math.cos(a / 12 * Math.PI)))) * u, cy = p[1] + Math.sin(a / 12 * Math.PI) * dist * u;
      let cost = dist;
      if (cx - bw / 2 < vx + m || cx + bw / 2 > vx + vw - m || cy - bh / 2 < vy + m || cy + bh / 2 > vy + vh - m) cost += 900;
      for (let n = 0; n < P.length; n += 4) if (Math.abs(P[n][0] - cx) < bw / 2 + m && Math.abs(P[n][1] - cy) < bh / 2 + m) cost += 25;
      for (const b of block) if (cx + bw / 2 > b[0] && cx - bw / 2 < b[2] && cy + bh / 2 > b[1] && cy - bh / 2 < b[3]) cost += 900;
      const own = Math.hypot(cx - p[0], cy - p[1]); for (const q of apexes) if (q !== p && Math.hypot(cx - q[0], cy - q[1]) < own) cost += 90;   // 離自己的彎最近，才不會看錯
      all.push([cost, cx, cy]);
    }
    return all; });
  const pair = (i, a, j, b) => (Math.abs(b[1] - a[1]) < bw + m && Math.abs(b[2] - a[2]) < bh + m ? 900 : 0) + (cross(apexes[i], [a[1], a[2]], apexes[j], [b[1], b[2]]) ? 400 : 0);   // 不重疊、指引線不交叉
  // 一起找：照三種先後順序各放一次，再輪流調整，取總扣分最低的一組
  const ids = apexes.map((_, i) => i); let put = null, low = Infinity;
  for (const order of [ids, [...ids].reverse(), [...ids].sort((a, b) => Math.min(...spots[b].map(o => o[0])) - Math.min(...spots[a].map(o => o[0])))]) {
    const at = [];
    for (let round = 0; round < 5; round++) for (const i of order) { let best = null, min = Infinity;
      for (const o of spots[i]) { let cost = o[0]; for (const j of ids) if (j !== i && at[j] && cost < min) cost += pair(i, o, j, at[j]); if (cost < min) { min = cost; best = o; } }
      at[i] = best; }
    let sum = 0; for (const i of ids) { sum += at[i][0]; for (const j of ids) if (j > i) sum += pair(i, at[i], j, at[j]); }
    if (sum < low) { low = sum; put = at; }
  }
  turns.forEach(({ c, i }, n) => {
    const p = apexes[n];
    const [, cx, cy] = put[n], on = i === sel, d = L.parts[i].loss, nw = tight ? bw : 27 * u, l = cx - bw / 2, t = cy - bh / 2;
    s += `<g data-sec="${i}"><line x1="${p[0]}" y1="${p[1]}" x2="${cx}" y2="${cy}" stroke="${on ? '#ffb000' : M ? '#1d2838' : '#6f7787'}" stroke-width="${1.3 * u}"/><circle cx="${p[0]}" cy="${p[1]}" r="${2 * u}" fill="#fff"/>
      <rect x="${l}" y="${t}" width="${bw}" height="${bh}" rx="${3 * u}" fill="#1e2026" stroke="${on ? '#ffb000' : '#0b0c0f'}" stroke-width="${1.3 * u}"/><rect x="${l}" y="${t}" width="${nw}" height="${bh}" rx="${3 * u}" fill="${on ? '#ffb000' : '#0f1013'}"/>
      <text x="${l + nw / 2}" y="${cy + 5.8 * u}" text-anchor="middle" font-size="${17 * u}" font-weight="700" font-style="italic" fill="${on ? '#141006' : '#fff'}">${c.no}</text>${tight ? '' : `<rect x="${l + nw + 7 * u}" y="${cy - 6 * u}" width="${3 * u}" height="${12 * u}" rx="${u}" fill="var(--${hue(L.parts[i])})"/><text x="${l + bw - 6 * u}" y="${cy + 5.4 * u}" text-anchor="end" font-size="${15.5 * u}" font-weight="600" fill="#f2f4f7">${sg(d)}</text>`}</g>`;
  });
  if (M) { const nx = vx + 26 * u, ny = vy + 27 * u;   // 指北針
    s += `<g transform="translate(${nx} ${ny})"><circle r="${15 * u}" fill="rgba(12,13,16,.85)"/><g transform="rotate(${M.north})"><path d="M0 ${-11 * u}L${4 * u} 0H${-4 * u}Z" fill="#ff4242"/><path d="M0 ${11 * u}L${4 * u} 0H${-4 * u}Z" fill="#d4dbe6"/></g></g>`; }
  box.innerHTML = `<svg viewBox="${vx} ${vy} ${vw} ${vh}" role="img" aria-label="賽道圖">${s}</svg>${viewTabs()}<div class="cs-lg">${legend}</div>`;
}

/* ---------- 走線：把一個彎放大，看你和參考圈的路線差在哪 ---------- */
let view = 'lap';                              // lap＝整圈、line＝走線
const viewTabs = () => `<div class="cs-view" role="group" aria-label="賽道圖"><button type="button" data-view="lap" class="${view === 'lap' ? 'on' : ''}">整圈</button><button type="button" data-view="line" class="${view === 'line' ? 'on' : ''}">走線</button></div>`;
const fixRef = t => t.replaceAll('參考圈', refName());
function linesOf() {                           // 每一圈的走線，同一個比較對象只算一次
  if (A.lines) return A.lines;
  const ref = full.get((versus === 'pro' ? proOf(now) : mineOf(now)).id), R = Line.smooth(ref.rows), all = now.laps.map(l => { const P = Line.smooth(full.get(l.id).rows); return { P, F: Line.follow(P, R) }; });
  const spots = A.sections.map((c, i) => c.type !== 'corner' ? null : Line.shape(R, c, A.sections[i + 1] && A.sections[i + 1].type === 'corner' ? A.sections[i + 1].brake : 0));
  const marks = all.map((l, n) => spots.map((q, i) => { if (!q) return null; const m = Line.measure(l.P, l.F, q); return { ...m, say: A.laps[n].parts[i].cut ? { key: 'cut', text: A.laps[n].parts[i].why.text, brief: '切西瓜，不算' } : Line.verdict(m, A.laps[n].parts[i].loss) }; }));
  const refK = R.map(p => p.k), stations = Array.from({ length: Math.floor((R.length - 1) * Line.GRID / Line.STEP) + 1 }, (_, i) => refK[Math.min(R.length - 1, Math.round(i * Line.STEP / Line.GRID))]);
  all.forEach(l => { l.K = Line.hasKerb(l.P) ? Line.kerbs(l.P, l.F) : null; });
  return A.lines = { R, all, spots, marks, K: Line.hasKerb(R) ? stations : null };
}
const lineSpan = q => [Math.max(0, q.start - 70), Math.min(A.len - 4, q.out + 50)];
// 路緣石：PRO 和每一圈壓到的地方合起來，畫成紅白相間的帶子（沒人壓過的路緣石不會出現）
function kerbStrips(D, i0, i1, d2) {
  const S = Line.STEP, from = [...(D.K ? [{ K: D.K, d: () => 0 }] : []), ...D.all.filter(l => l.K).map(l => ({ K: l.K, d: i => l.F[i] ? l.F[i].d : 99 }))]; let o = '';
  for (const [bit, w] of [[1, -.9], [2, .9]]) {
    const band = i => { const x = from.filter(l => l.K[i] & bit && Math.abs(l.d(i)) < 8).map(l => l.d(i) + w); return x.length ? [Math.min(...x) - .5, Math.max(...x) + .5] : null; };
    for (let i = i0; i < i1; i++) { const a = band(i); if (!a) continue; const b = band(i + 1) || a, p = (n, d) => { const r = Line.at(D.R, n * S); return [r.z + Math.cos(r.dir) * d, -(r.x - Math.sin(r.dir) * d)]; }; o += `<path d="${d2([p(i, a[0]), p(i + 1.1, b[0]), p(i + 1.1, b[1]), p(i, a[1])])}Z" fill="${(i >> 1) % 2 ? '#e8ebf0' : '#d33a3a'}" class="ln-kerb"/>`; }
  }
  return o;
}
function legendHigh(box, html) { const d = document.createElement('div'); d.className = 'cs-lg'; d.innerHTML = html; box.append(d); const h = d.offsetHeight; d.remove(); return h; }
function drawLine() {
  const box = $('#csMap'), W = box.clientWidth, sm = phone(), H = sm ? 330 : Math.round(root.clientHeight * .56), D = linesOf(), q = D.spots[sel], [a, b] = lineSpan(q), S = Line.STEP, i0 = Math.ceil(a / S), i1 = Math.floor(b / S);
  const legend = `<span><i style="background:var(--me)"></i>你</span><span><i style="background:var(--rf)"></i>${refName()}</span><span><i style="background:var(--me);width:3px;height:12px;vertical-align:-1px"></i><i style="background:var(--rf);width:3px;height:12px;vertical-align:-1px;margin-left:-3px"></i>開始轉向</span><span><i class="dash"></i>行進方向</span><span><i style="background:#3b404b;height:9px"></i>這幾圈開過的範圍（不是賽道邊線）</span>${D.K || D.all.some(l => l.K) ? '<span><i class="kerb"></i>有人壓過的路緣石</span>' : ''}`;
  const mine = D.all[lap].F, ref = [], me = [], wide = [], base = sm ? 6 : Math.max(28, legendHigh(box, legend)), head = 40;   // base：下面留給圖例（窄的畫面會變兩行），head：上面留給彎號按鈕
  const kept = D.all.filter(l => { for (let i = i0; i <= i1; i++) if (!l.F[i] || Math.abs(l.F[i].d) > 8) return false; return true; });   // 衝出去的圈不算進灰底
  for (let i = i0; i <= i1; i++) {
    const r = Line.at(D.R, i * S), nx = -Math.sin(r.dir), nz = Math.cos(r.dir), p = d => [r.z + nz * d, -(r.x + nx * d)];
    ref.push(p(0)); me.push(mine[i] && Math.abs(mine[i].d) < 25 ? p(mine[i].d) : null);
    const d = kept.map(l => l.F[i].d); wide.push([p(Math.min(0, ...d) - 1), p(Math.max(0, ...d) + 1)]);
  }
  // 轉到最能放大的角度，而且盡量從左邊進、右邊出
  const pad = sm ? 34 : 54, use = [...ref, ...me.filter(Boolean)]; let best = null;
  for (let g = 0; g < 360; g += 5) { const c = Math.cos(g * Math.PI / 180), s = Math.sin(g * Math.PI / 180), f = p => [p[0] * c - p[1] * s, p[0] * s + p[1] * c], Q = use.map(f), xs = Q.map(p => p[0]), ys = Q.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), k = Math.min((W - pad * 2) / (x1 - x0), (H - base - head - pad * 2) / (y1 - y0)), A0 = f(ref[0]), B0 = f(ref[ref.length - 1]), good = k * (B0[0] > A0[0] ? 1 : .7) * (Math.abs(A0[0] - x0) < 25 ? 1 : .85); if (!best || good > best.good) best = { good, k, f, ox: (x0 + x1) / 2, oy: (y0 + y1) / 2 }; }
  const to = p => { const [x, y] = best.f(p); return [W / 2 + (x - best.ox) * best.k, head + (H - base - head) / 2 + (y - best.oy) * best.k]; }, d2 = P => 'M' + P.map(p => to(p).map(v => v.toFixed(1)).join(' ')).join('L');
  const curve = P => { const Q = P.map(to), f = v => v.toFixed(1); let o = `M${f(Q[0][0])} ${f(Q[0][1])}`; for (let i = 1; i < Q.length - 1; i++) o += `Q${f(Q[i][0])} ${f(Q[i][1])} ${f((Q[i][0] + Q[i + 1][0]) / 2)} ${f((Q[i][1] + Q[i + 1][1]) / 2)}`; const e = Q[Q.length - 1]; return o + `L${f(e[0])} ${f(e[1])}`; };
  const put = (s, d) => { const r = Line.at(D.R, s); return to([r.z + Math.cos(r.dir) * d, -(r.x - Math.sin(r.dir) * d)]); }, m = D.marks[lap][sel], run = [[]]; me.forEach(p => p ? run[run.length - 1].push(p) : run.push([]));
  let s = `<path d="${d2([...wide.map(w => w[0]), ...wide.map(w => w[1]).reverse()])}Z" class="ln-road"/><path d="${curve(ref)}" class="ln-ref"/>${run.filter(r => r.length > 1).map(r => `<path d="${curve(r)}" class="ln-me"/>`).join('')}`;
  s = s.replace('<path d="' + curve(ref), kerbStrips(D, i0, i1, d2) + '<path d="' + curve(ref));
  // 行進方向
  const e0 = to(ref[6]), e1 = to(ref[9]), ang = Math.atan2(e1[1] - e0[1], e1[0] - e0[0]) * 180 / Math.PI; s += `<g transform="translate(${put(a + 14, -q.side * 9)}) rotate(${ang})"><path d="M-13 0H13m-6-6l6 6l-6 6" fill="none" stroke="#f2f4f7" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></g>`;
  // 開始轉向的位置：兩條短線
  const half = Math.max(2.2, 10 / best.k), tick = (at, d, col) => { const u = put(at, d - half), v = put(at, d + half); s += `<line x1="${u[0]}" y1="${u[1]}" x2="${v[0]}" y2="${v[1]}" stroke="#0b0c0f" stroke-width="6" stroke-linecap="round"/><line x1="${u[0]}" y1="${u[1]}" x2="${v[0]}" y2="${v[1]}" stroke="${col}" stroke-width="3.2" stroke-linecap="round"/>`; };
  tick(q.start, 0, 'var(--rf)'); if (m.early !== null && Math.abs(m.early) < 60) { const n = mine[Math.round((q.start - m.early) / S)]; if (n) tick(q.start - m.early, n.d, 'var(--me)'); }
  // 進彎角度：從你的位置畫兩支箭頭，藍＝參考圈的方向、琥珀＝你的方向
  const g = mine[Math.round(q.angle / S)]; if (m.angle !== null && Math.abs(m.angle) >= 2.5 && Math.abs(m.angle) < 60) { const r = Line.at(D.R, Math.round(q.angle / S) * S), o = put(q.angle, g.d), len = (sm ? 54 : 74) / best.k; for (const [t, col] of [[0, 'var(--rf)'], [g.turn * Math.PI / 180, 'var(--me)']]) { const d = r.dir + t, x = r.x - Math.sin(r.dir) * g.d + Math.cos(d) * len, z = r.z + Math.cos(r.dir) * g.d + Math.sin(d) * len, e = to([z, -x]), h = Math.atan2(e[1] - o[1], e[0] - o[0]) * 180 / Math.PI; s += `<line x1="${o[0]}" y1="${o[1]}" x2="${e[0]}" y2="${e[1]}" stroke="${col}" stroke-width="1.8" stroke-dasharray="5 4"/><path d="M-9-4.5L0 0L-9 4.5Z" fill="${col}" transform="translate(${e}) rotate(${h})"/>`; } }
  // 編號：跟下面的格子相同，線指到你的路線。2 放在彎內側（指到你開始轉向的短線），其他放彎外側，才不會擠在一起
  const far = sm ? 26 : 34; [[1, q.start - 24, m.entry], [2, m.early !== null && Math.abs(m.early) < 60 ? q.start - m.early : q.start, 0], [3, q.angle, m.angle === null ? null : 0], [4, q.apex, m.apex], [5, q.out, m.out]].forEach(([n, at, v]) => { if (v === null) return; const to2 = (n === 2 ? 1 : -1) * q.side, i = Math.round(at / S), d = mine[i] ? mine[i].d : 0, p = put(at, Math.abs(d) < 25 ? d : 0), o = put(at, 0), w = put(at, to2 * 10), l = Math.hypot(w[0] - o[0], w[1] - o[1]) || 1, edge = Math.max(0, d * to2) * best.k, c = [o[0] + (w[0] - o[0]) / l * (far + edge), o[1] + (w[1] - o[1]) / l * (far + edge)];
    s += `<line x1="${c[0]}" y1="${c[1]}" x2="${p[0]}" y2="${p[1]}" stroke="#f2f4f7" stroke-opacity=".55" stroke-width="1.2"/><circle cx="${p[0]}" cy="${p[1]}" r="3.4" fill="#fff" stroke="#0b0c0f" stroke-width="1.4"/><circle cx="${c[0]}" cy="${c[1]}" r="12" fill="#1e2026" stroke="#f2f4f7" stroke-width="1.4"/><text x="${c[0]}" y="${c[1] + 5.4}" text-anchor="middle" font-size="16" font-weight="700" fill="#fff">${n}</text>`; });
  const bar = 10 * best.k; s += `<g transform="translate(${W - 20 - bar} ${H - base - 10})"><path d="M0-5V0H${bar}V-5" fill="none" stroke="#b9c0cb" stroke-width="1.4"/><text x="${bar / 2}" y="-6" text-anchor="middle" font-size="13" fill="#b9c0cb">10 m</text></g>`;
  box.classList.add('plain');
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="彎 ${A.sections[sel].no} 的走線">${s}<circle id="lnMe" r="6" fill="var(--me)" stroke="#0b0c0f" stroke-width="2" visibility="hidden"/><circle id="lnRf" r="6" fill="var(--rf)" stroke="#0b0c0f" stroke-width="2" visibility="hidden"/></svg><div class="cs-turns${W < 440 ? ' slim' : ''}" role="group" aria-label="選彎"><span>彎</span>${A.sections.map((c, i) => c.type !== 'corner' ? '' : `<button type="button" data-sec="${i}" class="${i === sel ? 'on' : ''}" aria-label="彎 ${c.no}">${c.no}<i style="background:var(--${hue(A.laps[lap].parts[i])})"></i></button>`).join('')}</div>${viewTabs()}<div class="cs-lg">${legend}</div>`;
  const pick = box.querySelector('.cs-turns'); pick.scrollLeft = pick.querySelector('.on').offsetLeft - pick.clientWidth / 2; const more = () => pick.classList.toggle('more', pick.scrollLeft + pick.clientWidth < pick.scrollWidth - 3); pick.onscroll = more; more();   // 右邊還有彎：淡出提示可以滑
  return put;
}
function detailLine(put) {
  const D = linesOf(), q = D.spots[sel], c = A.sections[sel], m = D.marks[lap][sel], dock = $('#csDock'), p = A.laps[lap].parts[sel], same = D.marks.filter((x, n) => x[sel].say.key === m.say.key).length, often = !['ok', 'other', 'lost', 'cut'].includes(m.say.key) && same > 1 ? `　<em>${A.laps.length} 圈有 ${same} 圈這樣</em>` : '';
  const pos = (v, z) => v === null ? '–' : Math.abs(v) > 25 ? '太遠' : Math.abs(v) < z ? '差不多' : `${v > 0 ? '靠內' : '靠外'} ${Math.abs(v).toFixed(1)} m`, cell = (n, k, v, hot) => `<div class="${hot ? 'hot' : ''}"><small><i class="n">${n}</i>${k}</small><b class="${v === '差不多' ? 'eq' : ''}">${v}</b></div>`, key = m.say.key;
  const mineK = D.all[lap].K, lanes = D.K || mineK ? 42 : 0, kt = K => K ? Line.kerbText(K, q, ...lineSpan(q)).replace('草地', '<i class="gr"></i>草地') : '這一圈沒有資料';
  dock.innerHTML = `<div class="cs-dh"><h3><i>彎</i>${c.no}</h3><span>${fixRef(m.say.text)}${often}</span><b>${sg(p.loss)}<small>秒</small></b></div>
  <div class="rec-st ln">${cell(1, '入彎位置', pos(m.entry, .7), key === 'entry')}${cell(2, '開始轉向', m.early === null ? '–' : Math.abs(m.early) < 3 ? '差不多' : `${m.early > 0 ? '早' : '晚'} ${Math.round(Math.abs(m.early))} m`, key === 'late')}${cell(3, '進彎角度', m.angle === null ? '–' : Math.abs(m.angle) < 2.5 ? '差不多' : `${m.angle > 0 ? '多轉' : '少轉'} ${Math.round(Math.abs(m.angle))}°`, key === 'angle')}${cell(4, '彎心', pos(m.apex, .7), ['late', 'angle', 'wide', 'tight'].includes(key))}${cell(5, '出彎', pos(m.out, .7), ['out', 'run'].includes(key))}</div>
  ${lanes ? `<div class="cs-kb"><b>路緣石</b><span><i style="background:var(--rf)"></i>${kt(D.K)}</span><span><i style="background:var(--me)"></i>${kt(mineK)}</span></div>` : ''}
  ${history()}
  <div class="cs-k"><span><i style="background:var(--me)"></i>你</span><span><i style="background:var(--rf)"></i>${refName()}（直線）</span><span><i style="background:#5d6573"></i>你的其他圈</span><em>離 ${refName()} 的路線幾公尺</em></div><div class="cs-plot" id="csPlot"></div>`;
  const plot = $('#csPlot'), W = plot.clientWidth, ml = 46, mr = 12, S = Line.STEP, [a, b] = lineSpan(q), i0 = Math.ceil(a / S), i1 = Math.floor(b / S), room = phone() ? 210 : Math.max(150, Math.floor(dock.getBoundingClientRect().bottom - plot.getBoundingClientRect().top) - 10), x = s => ml + (s - a) / (b - a) * (W - ml - mr);
  const val = l => { const o = []; for (let i = i0; i <= i1; i++) o.push(l.F[i] ? l.F[i].d * q.side : null); return o; }, V = val(D.all[lap]), top = Math.min(10, Math.max(3, Math.ceil(Math.max(...V.map(v => Math.abs(v ?? 0))) + .5))), y = v => 6 + (top - v) / (2 * top) * (room - 32 - lanes);
  const path = v => { let o = '', pen = 'M'; v.forEach((d, n) => { if (d === null) { pen = 'M'; return; } o += `${pen}${x((i0 + n) * S).toFixed(1)} ${y(d).toFixed(1)}`; pen = 'L'; }); return o; };
  const step = top > 6 ? 4 : top > 3 ? 2 : 1; let s = `<defs><clipPath id="lnClip"><rect x="${ml}" y="6" width="${W - ml - mr}" height="${room - 32 - lanes}"/></clipPath></defs><rect x="${ml}" y="6" width="${W - ml - mr}" height="${room - 32 - lanes}" fill="#121317"/>`;
  for (let v = -Math.floor(top / step) * step; v <= top; v += step) s += `<line x1="${ml}" x2="${W - mr}" y1="${y(v)}" y2="${y(v)}" stroke="#22252c"/><text x="${ml - 7}" y="${y(v) + 4}" text-anchor="end" font-size="12.5" fill="#9aa1ad">${Math.abs(v)}</text>`;
  s += `<text x="${ml + 8}" y="21" font-size="13" fill="#b9c0cb">彎內</text><text x="${ml + 8}" y="${room - 33 - lanes}" font-size="13" fill="#b9c0cb">彎外</text>`;
  // 路緣石長條：上半＝彎內側的輪子、下半＝彎外側；整條綠＝兩輪以上在草地
  if (lanes) [[D.K, refName(), 'var(--rf)'], [mineK, '你', 'var(--me)']].forEach(([K, name, col], n) => {
    const top = room - 26 - lanes + 11 + n * 16; s += `<rect x="${ml}" y="${top}" width="${W - ml - mr}" height="13" fill="#17191e"/><text x="${ml - 7}" y="${top + 11}" text-anchor="end" font-size="12.5" fill="#b9c0cb">${name.slice(0, 3)}</text>`;
    if (!K) return void (s += `<text x="${ml + 8}" y="${top + 11}" font-size="12" fill="#9aa1ad">這一圈沒有路緣石資料</text>`);
    const bars = (on, dy, h, fill) => { for (let i = i0; i <= i1; i++) if (on(K[i])) { let e = i; while (e < i1 && on(K[e + 1])) e++; s += `<rect x="${x(i * S).toFixed(1)}" y="${top + dy}" width="${Math.max(2, x((e + 1) * S) - x(i * S)).toFixed(1)}" height="${h}" fill="${fill}"/>`; i = e; } };
    bars(k => k & 4, 0, 13, '#2f6b3d'); bars(k => k & (q.side > 0 ? 2 : 1), 1, 5, col); bars(k => k & (q.side > 0 ? 1 : 2), 7, 5, col);
  });
  for (let k = Math.ceil(a / 50) * 50; k <= b; k += 50) s += `<text x="${x(k)}" y="${room - 5}" text-anchor="middle" font-size="12.5" fill="#9aa1ad">${k}</text>`;
  let tops = ''; for (const [n, at] of [[1, q.start - 24], [2, q.start], [3, q.angle], [4, q.apex], [5, q.out]]) s += `<line x1="${x(at)}" x2="${x(at)}" y1="24" y2="${room - 26}" stroke="#3b404b" stroke-dasharray="2 3"/>`, tops += `<circle cx="${x(at)}" cy="16" r="8.5" fill="#1e2026" stroke="#6f7787"/><text x="${x(at)}" y="20.5" text-anchor="middle" font-size="13" font-weight="700" fill="#f2f4f7">${n}</text>`;
  s += `<g clip-path="url(#lnClip)" fill="none" stroke-linejoin="round">${D.all.map((l, n) => n === lap ? '' : `<path d="${path(val(l))}" stroke="#5d6573" stroke-width="1.2" stroke-opacity=".75"/>`).join('')}<path d="M${ml} ${y(0)}H${W - mr}" stroke="var(--rf)" stroke-width="2.2"/><path d="${path(V)}" stroke="var(--me)" stroke-width="2.6"/></g>${tops}`;
  plot.innerHTML = `<svg viewBox="0 0 ${W} ${room}" height="${room}" role="img" aria-label="彎 ${c.no} 離${refName()}路線的距離">${s}<line id="csCross" y1="24" y2="${room - 26}" stroke="#ffb000" stroke-opacity=".7" visibility="hidden"/></svg><div class="cs-tip"></div>`;
  const tip = plot.querySelector('.cs-tip'), cx = $('#csCross'), dots = [$('#lnMe'), $('#lnRf')];
  plot.onpointermove = e => { const i = Math.max(i0, Math.min(i1, Math.round((a + (e.clientX - plot.getBoundingClientRect().left - ml) / (W - ml - mr) * (b - a)) / S))), at = x(i * S), f = D.all[lap].F[i]; if (!f) return;
    cx.setAttribute('x1', at); cx.setAttribute('x2', at); cx.setAttribute('visibility', 'visible'); [f.d, 0].forEach((d, n) => { const o = put(i * S, d); dots[n].setAttribute('cx', o[0]); dots[n].setAttribute('cy', o[1]); dots[n].setAttribute('visibility', 'visible'); });
    const v = f.d * q.side, t = f.turn * q.side; tip.innerHTML = `${i * S} m<br>${v < 0 ? '靠外' : '靠內'} <b>${Math.abs(v).toFixed(1)}</b> m<br>${t < 0 ? '朝外' : '朝內'} <b>${Math.round(Math.abs(t))}</b> 度`; tip.style.display = 'block'; tip.style.left = (at > W * .72 ? at - 104 : at + 12) + 'px'; };
  plot.onpointerleave = () => { tip.style.display = 'none'; cx.setAttribute('visibility', 'hidden'); dots.forEach(d => d.setAttribute('visibility', 'hidden')); };
}

/* ---------- 清單：一格燈＝0.1 秒 ---------- */
function listCorners(L) {
  const cells = phone() ? 8 : 12, neg = phone() ? 2 : 4, unit = phone() ? .2 : .1;
  const leds = (d, st) => { const n = Math.abs(d) < .05 ? 0 : Math.max(1, Math.round(Math.abs(d) / unit)), c = st ? 's' : { bad: 'b', bad2: 'm', good: 'g', flat: 's' }[tone(d)]; let h = '';
    for (let i = neg; i > 0; i--) h += `<i class="${d < 0 && i <= n ? c : ''}"></i>`; h += '<i class="z"></i>'; for (let i = 1; i <= cells; i++) h += `<i class="${d > 0 && i <= n ? c : ''}"></i>`; return `<span class="leds" aria-hidden="true">${h}</span>`; };
  $('#csList').innerHTML = `<div class="rh"><h4>每個彎差多少</h4><span class="cnt">${A.sections.filter(s => s.type === 'corner').length}</span><small>一格 ${unit} 秒，往右是慢</small></div>` + A.sections.map((c, i) => {
    const p = L.parts[i], r = A.ref.parts[i];
    if (c.type === 'corner') return `<button type="button" class="cs-row ${i === sel ? 'sel' : ''}" data-sec="${i}"><span class="no"><small>彎</small>${c.no}</span><span class="tx">${view === 'line' && linesOf().marks[lap][i] ? linesOf().marks[lap][i].say.brief : brief(p, r)}<small>最低 ${Math.round(p.min)} / ${Math.round(r.min)} km/h</small></span>${leds(p.loss, p.cut)}<span class="d">${sg(p.loss)}</span></button>`;
    const why = p.top < r.top - 9 ? '車子設定或尾流' : p.inDiff < -4 ? '前一彎出彎較慢' : '差不多';
    return `<div class="cs-row st"><span class="no">直線</span><span class="tx">${why}<small>極速 ${Math.round(p.top)} / ${Math.round(r.top)} km/h</small></span>${leds(p.loss, 1)}<span class="d">${sg(p.loss)}</span></div>`;
  }).join('');
}

/* ---------- 彎道細節：車速、煞車、油門、時間差 ---------- */
function detail(L) {
  const c = A.sections[sel], p = L.parts[sel], r = A.ref.parts[sel], R = Math.round, dock = $('#csDock');
  const early = p.brake !== null && r.brake !== null ? r.brake - p.brake : null, full = p.full !== null && r.full !== null ? r.full - p.full : null;
  const eo = v => v === null ? '–' : v === 0 ? '一樣' : `${v > 0 ? '早' : '晚'} ${Math.abs(v)} m`, cell = (k, v) => `<div><small>${k}</small><b>${v}</b></div>`;
  dock.innerHTML = `<div class="cs-dh"><h3><i>彎</i>${c.no}</h3><span>${why(p)}</span><b>${sg(p.loss)}<small>秒</small></b></div>
  <div class="rec-st">${cell('煞車點', eo(early))}${cell('煞車秒數', `${p.secs.toFixed(2)}<i>/ ${r.secs.toFixed(2)}</i>`)}${cell('最低速 km/h', `${R(p.min)}<i>/ ${R(r.min)}</i>`)}${cell('踩滿油門', eo(full))}</div>
  ${history()}
  <div class="cs-k"><span><i style="background:var(--me)"></i>你</span><span><i style="background:var(--rf)"></i>${refName()}</span><em>橫軸：離起點線的距離（m）</em></div><div class="cs-plot" id="csPlot"></div>`;
  const plot = $('#csPlot'), W = plot.clientWidth, ml = 46, mr = 12, a = c.a, b = Math.min(c.b, A.len - 2), i0 = a / A.step | 0, i1 = b / A.step | 0;
  const room = phone() ? 340 : Math.max(300, Math.floor(dock.getBoundingClientRect().bottom - plot.getBoundingClientRect().top) - 10), hB = 38, hD = 46, gp = 12, hV = room - hB * 2 - hD - gp * 3 - 26;
  const x = s => ml + (s - a) / (b - a) * (W - ml - mr), G = A.ref;
  const vs = [...L.v.slice(i0, i1 + 1), ...G.v.slice(i0, i1 + 1)], lo = Math.floor((Math.min(...vs) - 12) / 50) * 50, hi = Math.ceil((Math.max(...vs) + 5) / 50) * 50, yv = v => 6 + (hi - v) / (hi - lo) * hV;
  const pts = (f, y) => { const o = []; for (let i = i0; i <= i1; i++) o.push(x(i * A.step).toFixed(1) + ' ' + y(f[i]).toFixed(1)); return o; };
  let s = ''; for (let v = lo; v <= hi; v += 50) s += `<line x1="${ml}" x2="${W - mr}" y1="${yv(v)}" y2="${yv(v)}" stroke="#22252c"/><text x="${ml - 7}" y="${yv(v) + 4}" text-anchor="end" font-size="12.5" fill="#9aa1ad">${v}</text>`;
  const st = (b - a) > 380 ? 100 : 50; for (let m = Math.ceil(a / st) * st; m <= b; m += st) s += `<line x1="${x(m)}" x2="${x(m)}" y1="6" y2="${room - 20}" stroke="#1a1c22"/><text x="${x(m)}" y="${room - 5}" text-anchor="middle" font-size="12.5" fill="#9aa1ad">${m}</text>`;
  const me = pts(L.v, yv), rf = pts(G.v, yv);
  s += `<path d="M${me.join('L')}L${[...rf].reverse().join('L')}Z" fill="rgba(255,66,66,.13)"/><path d="M${rf.join('L')}" fill="none" stroke="var(--rf)" stroke-width="2" stroke-linejoin="round"/><path d="M${me.join('L')}" fill="none" stroke="var(--me)" stroke-width="2.2" stroke-linejoin="round"/>`;
  const dot = (m, col, dn) => `<circle cx="${x(m.minAt)}" cy="${yv(m.min)}" r="4.5" fill="${col}" stroke="#0b0c0f" stroke-width="2"/><text x="${x(m.minAt)}" y="${yv(m.min) + (dn ? 20 : -10)}" text-anchor="middle" font-size="16" font-weight="700" fill="#f2f4f7">${R(m.min)}</text>`;
  s += dot(r, 'var(--rf)', p.min > r.min) + dot(p, 'var(--me)', p.min <= r.min);
  let top = 6 + hV + gp;
  for (const [key, name] of [['brk', '煞車'], ['thr', '油門']]) {
    const y = v => top + hB - Math.max(0, Math.min(100, v)) / 100 * (hB - 3), area = f => `M${x(i0 * A.step)} ${top + hB}L${pts(f, y).join('L')}L${x(i1 * A.step)} ${top + hB}Z`;
    s += `<rect x="${ml}" y="${top}" width="${W - ml - mr}" height="${hB}" fill="#121317"/><text x="${ml - 7}" y="${top + hB / 2 + 4}" text-anchor="end" font-size="12.5" fill="#9aa1ad">${name}</text><path d="${area(G[key])}" fill="rgba(141,184,238,.2)"/><path d="${area(L[key])}" fill="rgba(255,176,0,.2)"/><path d="M${pts(G[key], y).join('L')}" fill="none" stroke="var(--rf)" stroke-width="1.5"/><path d="M${pts(L[key], y).join('L')}" fill="none" stroke="var(--me)" stroke-width="1.6"/>`;
    top += hB + gp;
  }
  const dt = L.t.map((t, i) => (t - G.t[i]) / 1000), base = dt[i0], dv = dt.map(v => v - base), win = dv.slice(i0, i1 + 1), dmx = Math.max(.1, ...win), dmn = Math.min(0, ...win), yd = v => top + 4 + (dmx - v) / (dmx - dmn) * (hD - 8), dl = pts(dv, yd), end = dv[i1];
  s += `<rect x="${ml}" y="${top}" width="${W - ml - mr}" height="${hD}" fill="#121317"/><text x="${ml - 7}" y="${top + hD / 2 + 4}" text-anchor="end" font-size="12.5" fill="#9aa1ad">時間差</text><line x1="${ml}" x2="${W - mr}" y1="${yd(0)}" y2="${yd(0)}" stroke="#4a505c" stroke-dasharray="2 3"/><path d="M${x(i0 * A.step)} ${yd(0)}L${dl.join('L')}L${x(i1 * A.step)} ${yd(0)}Z" fill="${end > 0 ? 'rgba(255,66,66,.22)' : 'rgba(62,240,138,.18)'}"/><path d="M${dl.join('L')}" fill="none" stroke="var(--${end > 0 ? 'bad' : 'good'})" stroke-width="1.8"/><text x="${W - mr - 6}" y="${end > (dmx + dmn) / 2 ? yd(end) + 17 : yd(end) - 6}" text-anchor="end" font-size="14" font-weight="700" fill="#f2f4f7">${sg(p.loss)}</text>`;
  plot.innerHTML = `<svg viewBox="0 0 ${W} ${room}" height="${room}" role="img" aria-label="彎 ${c.no} 的車速、煞車、油門與時間差">${s}<line id="csCross" y1="6" y2="${room - 20}" stroke="#ffb000" stroke-opacity=".7" visibility="hidden"/></svg><div class="cs-tip"></div>`;
  const tip = plot.querySelector('.cs-tip'), cx = $('#csCross');
  plot.onpointermove = e => { const i = Math.max(i0, Math.min(i1, R((a + (e.clientX - plot.getBoundingClientRect().left - ml) / (W - ml - mr) * (b - a)) / A.step))), at = x(i * A.step);
    cx.setAttribute('x1', at); cx.setAttribute('x2', at); cx.setAttribute('visibility', 'visible');
    tip.innerHTML = `${i * A.step} m<br><b>${R(L.v[i])}</b> 你<br><b>${R(G.v[i])}</b> ${refName()}<br><b>${sg(dv[i])}</b> 秒`; tip.style.display = 'block'; tip.style.left = (at > W * .72 ? at - 104 : at + 12) + 'px'; };
  plot.onpointerleave = () => { tip.style.display = 'none'; cx.setAttribute('visibility', 'hidden'); };
}

/* ---------- 首頁入口 ---------- */
const card = document.createElement('div');
card.className = 'hcard hc-room'; card.id = 'goRoom';
card.innerHTML = `<svg class="hc-scene" viewBox="0 0 1400 1045" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><image href="home-room.jpg?v=1" width="1400" height="1045"/>
  <g class="hc-marker" filter="url(#hShadow)"><rect x="660" y="215" width="150" height="150" rx="30" fill="#0d0e11"/><rect x="661.5" y="216.5" width="147" height="147" rx="29" fill="none" stroke="rgba(255,255,255,.2)" stroke-width="3"/>
  <g transform="translate(687 240)" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"><circle cx="48" cy="55" r="36"/><path d="M48 55V34M48 55l13 9M48 19V7M36 6h24M79 25l7-7"/></g><path d="M719 364 L735 385 L751 364Z" fill="#0d0e11"/></g></svg>
  <div class="hc-body"><div class="hc-title">賽道工程室</div><div class="hc-sub" id="hcRoomSub">每個彎差在哪</div><div class="hc-stat" id="hcRoomStat">讀取中…</div><div class="hc-go hc-ghost" aria-hidden="true">進入 ▶</div></div>`;
card.onclick = open;
$('#homeScreen').append(card);
function cardText() {
  const s = list && sessions()[0], stat = $('#hcRoomStat');
  if (!s) { stat.innerHTML = '還沒有圈資料<br>接上儀表板跑完，會自動傳上來'; return; }
  const pro = proOf(s), b = fastest(clean(s.laps));
  $('#hcRoomSub').textContent = `${list.filter(l => l.who !== 'PRO').length} 圈・${sessions().length} 場`;
  stat.innerHTML = `最近一場最快 <b>${gt(b.ms)}</b><br>${pro ? `離 PRO <b>${sg((b.ms - pro.ms) / 1000, 3)}</b> 秒` : '還沒有 PRO 可以比'}`;
}
function refreshCard() { if (Api.remote()) loadList().then(cardText, cardText); else cardText(); }

// 別的畫面打開時，工程室自動收起來；頂列的位置名稱跟著換
const others = ['homeScreen', 'worldScreen', 'regionScreen', 'garageScreen'].map(id => $('#' + id));
new MutationObserver(() => { if (isOpen() && others.some(o => !o.classList.contains('hidden'))) { root.classList.add('hidden'); renderTopbar(); cardText(); } }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
const topbar = window.renderTopbar;
window.renderTopbar = () => { topbar(); if (isOpen()) $('#tbPlace').textContent = '賽道工程室'; };
let timer; addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => { if (isOpen() && A) render(); }, 150); });
refreshCard();
return { open };
})();
