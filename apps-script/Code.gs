/**
 * GT7 賽事戰績簿 — Google Apps Script 後端
 *
 * 第一次部署：
 *  1. 專案設定 → 指令碼屬性，新增：
 *       GEMINI_API_KEY = 你的 Gemini 金鑰
 *     （可選）GEMINI_API_KEY_2 ～ GEMINI_API_KEY_6 = 其他 Google 帳號的金鑰；前一把額度用完會自動換下一把
 *       設好後在編輯器執行 testKeys 檢查每把是否有效（不消耗額度）
 *       PASSCODE       = 自訂通關密碼（前端 ⚙ 設定要填一樣的）
 *     （可選）GEMINI_MODELS = gemini-2.5-flash,gemini-flash-lite-latest   ← 依序嘗試，額度滿就換下一個
 *  2. 在編輯器選 setup 函式按「執行」，授權後會建立 Sheet、Drive 資料夾、每小時排程。
 *  3. 部署 → 新增部署作業 → 網頁應用程式：執行身分「我」、存取權「所有人」→ 複製 /exec 網址貼到前端設定。
 */

const SHEET_REC = '紀錄', SHEET_TRK = '自訂賽道', SHEET_Q = '排隊';
const REC_COLS = ['id', 'createdAt', 'raceDate', 'trackId', 'layout', 'event', 'ppLimit', 'position', 'totalCars',
  'car', 'time', 'laps', 'fastestLap', 'note', 'imageId', 'imageHash', 'source', 'carBox', 'screen'];  // carBox 已停用（v32 殘留欄），screen＝截圖畫面種類
const TRK_COLS = ['id', 'zh', 'en', 'country', 'cc', 'region', 'lat', 'lon', 'layouts'];
// 圈資料（賽道工程室）：GT7 儀表板每跑一圈傳一筆。data＝每 4 公尺一點的整理結果（base64），一定要放最後一欄
const SHEET_LAP = '圈資料';
const LAP_COLS = ['id', 'at', 'session', 'lap', 'who', 'flying', 'ms', 'car', 'count', 'step', 'len', 'x0', 'z0', 'stop', 'tyre', 'note', 'data'];
const Q_COLS = ['id', 'createdAt', 'imageId', 'imageHash', 'status', 'result', 'error', 'context'];
// 2026-11-12 實測：gemini-flash-latest（3.8 Flash）常過載、帶完整賽道清單時會整個卡住不回應 → 不用
// 2.5 Flash 約 5 秒、Flash-Lite 約 2 秒，都讀得正確
const DEFAULT_MODELS = 'gemini-2.5-flash,gemini-flash-lite-latest';

const props = () => PropertiesService.getScriptProperties();

/* ───────── 初始化 ───────── */
function setup() {
  const p = props();
  let ss;
  if (p.getProperty('SHEET_ID')) ss = SpreadsheetApp.openById(p.getProperty('SHEET_ID'));
  else { ss = SpreadsheetApp.create('GT7 賽事紀錄'); p.setProperty('SHEET_ID', ss.getId()); }
  ensureSheet_(ss, SHEET_REC, REC_COLS);
  ensureSheet_(ss, SHEET_TRK, TRK_COLS);
  ensureSheet_(ss, SHEET_Q, Q_COLS);
  const def = ss.getSheetByName('工作表1') || ss.getSheetByName('Sheet1');
  if (def && ss.getSheets().length > 1) ss.deleteSheet(def);

  if (!p.getProperty('FOLDER_ID')) p.setProperty('FOLDER_ID', DriveApp.createFolder('GT7 截圖').getId());

  if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'processQueue')) {
    ScriptApp.newTrigger('processQueue').timeBased().everyHours(1).create();
  }
  Logger.log('Sheet：' + ss.getUrl());
  Logger.log('Drive 資料夾：' + DriveApp.getFolderById(p.getProperty('FOLDER_ID')).getUrl());
  if (!p.getProperty('GEMINI_API_KEY')) Logger.log('⚠ 還沒設定 GEMINI_API_KEY');
  if (!p.getProperty('PASSCODE')) Logger.log('⚠ 還沒設定 PASSCODE');
}

function ensureSheet_(ss, name, cols) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) { sh.appendRow(cols); sh.setFrozenRows(1); }
  return sh;
}
const ss_ = () => SpreadsheetApp.openById(props().getProperty('SHEET_ID'));
const sheet_ = name => ss_().getSheetByName(name);

/* ───────── HTTP 入口 ───────── */
function doGet() { return json_({ ok: true, msg: 'GT7 race log API' }); }

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    const pass = props().getProperty('PASSCODE');
    if (!pass || req.pass !== pass) throw new Error('通關密碼錯誤');
    const fn = ACTIONS[req.action];
    if (!fn) throw new Error('未知的動作：' + req.action);
    return json_(Object.assign({ ok: true }, fn(req)));
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}
const json_ = o => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);

const ACTIONS = {
  list() {
    return {
      records: readAll_(SHEET_REC, REC_COLS),
      customTracks: readAll_(SHEET_TRK, TRK_COLS),
      queue: readAll_(SHEET_Q, Q_COLS).map(q => { delete q.context; return q; }),
    };
  },

  save(req) {
    const rec = req.record;
    if (!rec || !rec.id) throw new Error('缺少紀錄');
    delete rec.imageData;
    withLock_(() => {
      upsert_(SHEET_REC, REC_COLS, rec);
      if (req.queueId) deleteRow_(SHEET_Q, req.queueId);
    });
    return { record: rec };
  },

  delete(req) {
    const all = readAll_(SHEET_REC, REC_COLS);
    const rec = all.find(r => r.id === req.id);
    withLock_(() => deleteRow_(SHEET_REC, req.id));
    // 截圖一起丟進雲端硬碟垃圾桶（30 天內可還原）；其他紀錄還在用同一張就保留
    let trashed = false;
    if (rec && rec.imageId && !all.some(r => r.id !== req.id && r.imageId === rec.imageId)) {
      try { DriveApp.getFileById(rec.imageId).setTrashed(true); trashed = true; } catch (e) { /* 檔案已不存在 */ }
    }
    return { trashed };
  },

  addTrack(req) {
    const t = Object.assign({}, req.track);
    if (Array.isArray(t.layouts)) t.layouts = t.layouts.map(l => Array.isArray(l) ? l[0] : l).join('|');
    withLock_(() => upsert_(SHEET_TRK, TRK_COLS, t));
    return {};
  },

  saveImage(req) { return { imageId: saveImage_(req.data, req.mime, req.hash) }; },

  recognize(req) {
    const dupRec = readAll_(SHEET_REC, REC_COLS).find(r => r.imageHash && r.imageHash === req.hash);
    if (dupRec) return { status: 'duplicate', record: dupRec };
    if (readAll_(SHEET_Q, Q_COLS).some(q => q.imageHash === req.hash)) return { status: 'queued_already' };

    const t0 = Date.now();
    const imageId = saveImage_(req.data, req.mime, req.hash);
    console.log(`[辨識] 截圖存入 Drive ${Date.now() - t0}ms`);
    const context = { playerName: req.playerName || '', tracks: req.tracks || [] };
    try {
      // 時間預算 50 秒：超過就不再換金鑰，改排進「待確認」，讓網頁盡快拿到回應
      const result = recognize_(req.data, req.mime, context, t0 + 50000);
      console.log(`[辨識] 完成，總共 ${Date.now() - t0}ms（金鑰${result.keyNo}／${result.model}）`);
      return { status: 'ok', imageId, result };
    } catch (err) {
      console.log(`[辨識] 失敗 ${Date.now() - t0}ms：${err.message}`);
      if (err.quota) {
        withLock_(() => appendRow_(SHEET_Q, Q_COLS, {
          id: Utilities.getUuid(), createdAt: new Date().toISOString(), imageId, imageHash: req.hash,
          status: 'pending', result: '', error: '', context: JSON.stringify(context),
        }));
        return { status: 'queued', imageId };
      }
      return { status: 'error', imageId, error: String(err.message || err) };
    }
  },

  processQueue() { return processQueue(); },

  /* ── 圈資料：板子用 lapPing／lapPut，網頁用 lapList／lapGet／lapSet／lapDelete ── */
  lapPing() { return {}; },

  lapPut(req) {
    const row = lapRow_(req.lap);
    return withLock_(() => {
      ensureSheet_(ss_(), SHEET_LAP, LAP_COLS);
      if (findRow_(SHEET_LAP, row.id) > 0) return { already: true };   // 板子沒收到回應會重送
      appendRow_(SHEET_LAP, LAP_COLS, row);
      return {};
    });
  },

  // 清單不含 data，才不會每次都讀好幾 MB
  lapList() { return { laps: lapSheet_() ? readAll_(SHEET_LAP, LAP_COLS.slice(0, -1)) : [] }; },

  lapGet(req) {
    const ids = (req.ids || []).map(String).slice(0, 20), sh = lapSheet_();
    if (!sh) return { laps: [] };
    return { laps: ids.map(id => {
      const r = findRow_(SHEET_LAP, id);
      if (r < 0) return null;
      const v = sh.getRange(r, 1, 1, LAP_COLS.length).getDisplayValues()[0];
      return Object.fromEntries(LAP_COLS.map((c, i) => [c, v[i]]));
    }).filter(Boolean) };
  },

  // 只能改胎種和備註
  lapSet(req) {
    const sh = lapSheet_(), ids = (req.ids || []).map(String);
    let changed = 0;
    if (sh) withLock_(() => ids.forEach(id => {
      const r = findRow_(SHEET_LAP, id);
      if (r < 0) return;
      ['tyre', 'note'].forEach(c => { if (req[c] != null) sh.getRange(r, LAP_COLS.indexOf(c) + 1).setNumberFormat('@').setValue(String(req[c]).slice(0, 200)); });
      changed++;
    }));
    return { changed };
  },

  lapDelete(req) {
    if (lapSheet_()) withLock_(() => (req.ids || []).forEach(id => deleteRow_(SHEET_LAP, id)));
    return {};
  },
};

/* ───────── 圈資料 ───────── */
const lapSheet_ = () => ss_().getSheetByName(SHEET_LAP);

// 檢查板子傳來的一圈，並算出起點位置和最長停車時間（進站用）
function lapRow_(lap) {
  const n = lap && Number(lap.count);
  if (!lap || !/^[\w-]{6,40}$/.test(lap.id || '') || !(n >= 50 && n <= 1536) || !(Number(lap.ms) > 0)) throw new Error('圈資料不完整');
  const b = Utilities.base64Decode(lap.data).map(v => v & 255);
  if (b.length !== n * 12) throw new Error('圈資料長度不對');
  const i16 = i => (b[i] | b[i + 1] << 8) << 16 >> 16;
  const f32 = i => {
    const v = (b[i] | b[i + 1] << 8 | b[i + 2] << 16 | b[i + 3] << 24) >>> 0, e = v >>> 23 & 255, m = v & 0x7fffff;
    return (v >>> 31 ? -1 : 1) * (e ? (1 + m / 0x800000) * Math.pow(2, e - 127) : m / 0x800000 * Math.pow(2, -126));
  };
  let stop = 0;
  for (let i = 1; i < n; i++) stop = Math.max(stop, f32(i * 12 + 4) - f32(i * 12 - 8));
  return {
    id: lap.id, at: new Date(Number(lap.when) > 1.7e9 ? Number(lap.when) * 1000 : Date.now()).toISOString(), session: lap.session, lap: lap.lap,
    who: lap.who === 'PRO' ? 'PRO' : 'ME', flying: Number(lap.flying) ? 1 : 0, ms: Math.round(Number(lap.ms)), car: lap.car, count: n, step: lap.step, len: lap.len,
    x0: i16(0) / 2, z0: i16(2) / 2, stop: (stop / 1000).toFixed(1), tyre: '', note: '', data: lap.data,
  };
}

/* ───────── 排隊自動重試（每小時觸發） ───────── */
function processQueue() {
  const items = readAll_(SHEET_Q, Q_COLS).filter(q => q.status === 'pending');
  const stopAt = Date.now() + 4 * 60 * 1000; // Apps Script 單次最多 6 分鐘，留餘裕
  const savedHashes = new Set(readAll_(SHEET_REC, REC_COLS).map(r => r.imageHash).filter(Boolean));
  let done = 0;
  for (const q of items) {
    if (Date.now() > stopAt) break;
    // 這張已經手動存成紀錄了（例如網頁等逾時改手動填）→ 從排隊移除
    if (q.imageHash && savedHashes.has(q.imageHash)) { withLock_(() => deleteRow_(SHEET_Q, q.id)); continue; }
    try {
      const blob = DriveApp.getFileById(q.imageId).getBlob();
      const result = recognize_(Utilities.base64Encode(blob.getBytes()), blob.getContentType(), JSON.parse(q.context || '{}'), Math.min(stopAt, Date.now() + 90000));
      withLock_(() => upsert_(SHEET_Q, Q_COLS, Object.assign(q, { status: 'ready', result: JSON.stringify(result), error: '' })));
      done++;
    } catch (err) {
      if (err.quota) break; // 額度還沒恢復，下次再試
      withLock_(() => upsert_(SHEET_Q, Q_COLS, Object.assign(q, { status: 'failed', error: String(err.message || err) })));
    }
  }
  return { done, left: items.length - done };
}

/* ───────── Gemini 辨識 ───────── */
// 成績換算：第二名以後畫面只有「+差距」，用第一名總時間加回去，得到自己的總時間（例如 13'33.978 + 09.084 → 13'43.062）
// 被套圈（"1 Lap"）或讀不出數字時保留原文
function timeSec_(s) {
  const p = String(s || '').trim().replace(/^\+/, '').replace(/[′'’]/g, ':').split(':');
  return !p[0] || p.some(x => !/^\d+(\.\d+)?$/.test(x)) ? NaN : p.reduce((t, x) => t * 60 + +x, 0);
}
function fmtTime_(sec) {
  const ms = Math.round(sec * 1000), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, r = (ms % 60000) / 1000;
  const ss = r.toFixed(3).padStart(6, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}'${ss}` : `${m}'${ss}`;   // 遊戲寫法 13'43.062
}
function fullTime_(time, winner, pos) {
  const t = String(time || '').trim();
  if (+pos === 1 || !/^\+/.test(t)) { const s = timeSec_(t); return isNaN(s) ? t : fmtTime_(s); }
  const w = timeSec_(winner), g = timeSec_(t);
  return isNaN(w) || isNaN(g) ? t : fmtTime_(w + g);
}

function recognize_(b64, mime, ctx, deadline, only) {
  if (!geminiKeys_().length) throw new Error('後端還沒設定 GEMINI_API_KEY');
  const trackList = (ctx.tracks || []).map(t => {
    const lays = (t.layouts || []).map(l => Array.isArray(l) ? (l[1] ? `${l[0]}（${l[1]}）` : l[0]) : l).join(' / ');
    const evs = (t.events || []).map(e => `${e[0]}（${e[1]}${e[2] ? '，' + e[2] + '圈' : ''}）`).join(' / ');
    return `- ${t.id}: ${t.zh}${t.en ? ' / ' + t.en : ''}${lays ? '\n    配置: ' + lays : ''}${evs ? '\n    賽事: ' + evs : ''}`;
  }).join('\n');

  const prompt = `這是 Gran Turismo 7（跑車浪漫旅 7）的比賽結算畫面截圖，介面可能是中文或英文。請讀出以下資料，只回傳 JSON。

玩家本人在遊戲裡的名稱是「${ctx.playerName || '（未提供）'}」。結算表中玩家本人那一列的名字通常用金色／黃色字顯示（和其他白色名字不同）。
請找出玩家本人那一列，回報他的名次、車輛、時間欄位。若名稱對不上，以金色／黃色字那一列為準。

欄位說明：
- event：畫面上方的賽事名稱（例如 World Touring Car 800）。若該賽道的「賽事」清單裡有對應的，請回傳清單上的寫法；同一賽事在該賽道有多個配置時，用畫面上的配置和圈數判斷是哪一個
- trackName：畫面上看到的賽道／佈局原文（例如 Spa 24h Layout）
- trackId：從下方賽道清單中挑出最符合的 id（畫面可能顯示中文或英文名稱）；真的找不到就給空字串
- layout：從該賽道的「配置」清單中挑最符合的，回傳括號前的中文名稱；清單沒有就照畫面原文
- position：玩家名次（整數）
- totalCars：結算表總共幾列（整數）
- car：玩家車輛名稱，照畫面原文
- time：玩家那一列 Time 欄的原文（第一名是總時間，其他是 +差距 或 "1 Lap"）
- winnerTime：第一名那一列 Time 欄的總時間原文（例如 13'33.978）
- laps：整場比賽的總圈數。結算畫面通常沒有寫總圈數，這時給 0。注意：畫面下方「最速圈：車手名 時間 - 圈數 9」的數字是「最速圈發生在第 9 圈」，不是比賽圈數，絕對不要填進 laps
- fastestLap：必填。結算畫面最下方一定有一行「最速圈：車手名 時間 - 圈數 N」（下雨、被套圈也一樣），照抄成「車手名 時間（第 N 圈）」，例如 "I. Fraga 2:14.130（第 9 圈）"。時間要完整的 分:秒.毫秒。真的完全看不到才給空字串
- screen：截圖是哪一種畫面。"board"＝比賽剛結束的結算表（深色背景，賽事標誌與賽道名在畫面上方正中間，表格最多列 12 名，最下方有「繼續」）；"menu"＝「競賽結果」選單畫面（最上方有點數／收藏家等級等資訊列，表格左上寫「競賽結果 - 賽事名」，表格只列 8 名，下方有重播／重試按鈕）
- ppLimit：畫面上明確寫出的 PP 上限數字，沒有就給 0（注意：賽事名稱裡的數字如 Sunday Cup 400 不是 PP 上限）

賽道清單：
${trackList}`;

  const schema = {
    type: 'OBJECT',
    properties: {
      event: { type: 'STRING' }, trackName: { type: 'STRING' }, trackId: { type: 'STRING' }, layout: { type: 'STRING' },
      position: { type: 'INTEGER' }, totalCars: { type: 'INTEGER' }, car: { type: 'STRING' }, time: { type: 'STRING' }, winnerTime: { type: 'STRING' },
      laps: { type: 'INTEGER' }, fastestLap: { type: 'STRING' }, ppLimit: { type: 'INTEGER' }, screen: { type: 'STRING', enum: ['board', 'menu'] },
    },
    required: ['event', 'trackName', 'trackId', 'layout', 'position', 'totalCars', 'car', 'time', 'fastestLap', 'screen'],
  };
  const body = {
    contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime || 'image/jpeg', data: b64 } }] }],
    generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: schema },
  };

  // 順序：先用「最好的模型」把每一把金鑰都試過，全部額度滿了才降到下一個模型（例如 Flash-Lite）
  const models = only ? [only.model] : (props().getProperty('GEMINI_MODELS') || DEFAULT_MODELS).split(',').map(s => s.trim()).filter(Boolean);
  const keys = only ? geminiKeys_().slice(0, 1) : geminiKeys_();
  const cache = CacheService.getScriptCache();
  let lastMsg = '';
  for (const m of models) {
    for (const k of keys) {
      const tag = `gx:${k.no}:${m}`;
      if (cache.get(tag)) { lastMsg = `金鑰${k.no}/${m} 先前已滿`; continue; } // 近期已知額度滿，略過省時間
      if (deadline && Date.now() > deadline) {                               // 超過時間預算：改排隊，不再等
        const e = new Error(`辨識逾時（已等超過時間預算；最後：${lastMsg || '無'}）`); e.quota = true; throw e;
      }
      // 請模型用「低思考」加快速度；若這個模型不支援此設定（回 400），記住後改用一般模式重送
      const lowThink = !cache.get('nothink:' + m);
      const send = withThink => {
        const b = JSON.parse(JSON.stringify(body));
        if (withThink) b.generationConfig.thinkingConfig = { thinkingLevel: 'low' };
        const t = Date.now();
        const r = UrlFetchApp.fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
          method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': k.key },
          payload: JSON.stringify(b), muteHttpExceptions: true,
        });
        console.log(`[Gemini] 金鑰${k.no}/${m}${withThink ? '（低思考）' : ''} → HTTP ${r.getResponseCode()}，${Date.now() - t}ms`);
        return r;
      };
      let res = send(lowThink);
      if (lowThink && res.getResponseCode() === 400 && /thinking/i.test(res.getContentText())) {
        cache.put('nothink:' + m, '1', 21600);
        res = send(false);
      }
      const code = res.getResponseCode(), text = res.getContentText();
      if (code === 200) {
        const j = JSON.parse(text);
        const out = JSON.parse(j.candidates[0].content.parts.map(p => p.text || '').join(''));
        ['laps', 'ppLimit'].forEach(x => { if (!out[x]) out[x] = ''; });
        out.time = fullTime_(out.time, out.winnerTime, out.position);
        out.model = m; out.keyNo = k.no;
        return out;
      }
      lastMsg = `金鑰${k.no}/${m} → ${code}`;
      if (code === 429) { cache.put(tag, '1', 1800); continue; }        // 額度滿：30 分鐘內不再試這把＋這個模型
      if (code === 503 || code === 500) continue;                        // Google 忙碌：換下一把
      if (code === 404) { cache.put(tag, '1', 21600); continue; }       // 這把金鑰叫不到這個模型
      if (code === 403 || (code === 400 && /API key|API_KEY/i.test(text))) { cache.put(tag, '1', 21600); continue; } // 金鑰無效或被停用
      throw new Error(`Gemini ${code}: ${text.slice(0, 300)}`);
    }
  }
  const err = new Error(`Gemini 額度用完或暫時無法使用（${keys.length} 把金鑰都試過；最後：${lastMsg}）`);
  err.quota = true;
  throw err;
}

// 金鑰清單：GEMINI_API_KEY 為主，GEMINI_API_KEY_2～_6 為備援（建議放不同 Google 帳號的金鑰，各有獨立免費額度）
function geminiKeys_() {
  const p = props(), out = [];
  ['GEMINI_API_KEY', 'GEMINI_API_KEY_2', 'GEMINI_API_KEY_3', 'GEMINI_API_KEY_4', 'GEMINI_API_KEY_5', 'GEMINI_API_KEY_6'].forEach((n, i) => {
    const v = String(p.getProperty(n) || '').trim();
    if (v) out.push({ name: n, no: i + 1, key: v });
  });
  return out;
}

// 診斷：在編輯器執行。拿雲端最新一張截圖，用金鑰 1 照正式辨識的方式送給各模型，看各花幾秒（每個模型用掉 1 次額度）
// 順序：快的先跑，懷疑會卡的 3.8 Flash 放最後，避免整個執行被卡死而看不到其他結果
function pingModels() {
  const files = DriveApp.getFolderById(props().getProperty('FOLDER_ID')).getFiles();
  let f = null;
  while (files.hasNext()) { const x = files.next(); if (!f || x.getDateCreated() > f.getDateCreated()) f = x; }
  if (!f) { Logger.log('雲端資料夾沒有截圖'); return; }
  const blob = f.getBlob(), b64 = Utilities.base64Encode(blob.getBytes());
  const q = readAll_(SHEET_Q, Q_COLS).find(x => x.context);
  const ctx = q ? JSON.parse(q.context) : { playerName: '', tracks: [] };
  Logger.log(`測試截圖：${f.getName()}（${f.getDateCreated()}，${Math.round(blob.getBytes().length / 1024)} KB）；賽道清單 ${ctx.tracks.length} 條`);
  for (const m of ['gemini-2.5-flash', 'gemini-flash-lite-latest']) {
    const t = Date.now();
    try {
      const out = recognize_(b64, blob.getContentType(), ctx, 0, { model: m });
      Logger.log(`✅ ${m} → ${Date.now() - t}ms：${out.trackName}／${out.car}／第 ${out.position} 名（共 ${out.totalCars} 台，畫面 ${out.screen}）／時間 ${out.time}（第一名 ${out.winnerTime || '-'}）／圈數 ${out.laps || '-'}／最速圈 ${out.fastestLap || '-'}`);
    } catch (e) { Logger.log(`❌ ${m} → ${Date.now() - t}ms：${String(e.message).slice(0, 200)}`); }
  }
}

// 診斷：在編輯器執行，檢查每把金鑰是否有效、叫得到哪些設定的模型（只查模型清單，不消耗辨識額度）
function testKeys() {
  const models = (props().getProperty('GEMINI_MODELS') || DEFAULT_MODELS).split(',').map(s => s.trim());
  for (const k of geminiKeys_()) {
    const res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': k.key }, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) { Logger.log(`❌ ${k.name}（金鑰${k.no}）無效：HTTP ${res.getResponseCode()}`); continue; }
    const names = (JSON.parse(res.getContentText()).models || []).map(x => x.name.replace('models/', ''));
    Logger.log(`✅ ${k.name}（金鑰${k.no}）有效；設定的模型：` + models.map(m => `${m}${names.includes(m) ? '✓' : '✗'}`).join('、'));
  }
  CacheService.getScriptCache().removeAll(geminiKeys_().flatMap(k => models.map(m => `gx:${k.no}:${m}`)));
  Logger.log('（已清除「額度已滿」暫存，下次辨識會重新試每把金鑰）');
}

/* ───────── Drive ───────── */
function saveImage_(b64, mime, hash) {
  const folder = DriveApp.getFolderById(props().getProperty('FOLDER_ID'));
  const name = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMMdd-HHmmss') + '-' + String(hash || '').slice(0, 8) + '.jpg';
  const file = folder.createFile(Utilities.newBlob(Utilities.base64Decode(b64), mime || 'image/jpeg', name));
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); // 前端縮圖要能直接顯示
  return file.getId();
}

/* ───────── Sheet 工具 ───────── */
function readAll_(name, cols) {
  const sh = sheet_(name), n = sh.getLastRow();
  if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, cols.length).getDisplayValues()
    .map(row => Object.fromEntries(cols.map((c, i) => [c, row[i]])))
    .filter(o => o.id);
}
// 一律存成純文字，避免 Sheet 把 1:01:36.266、日期、+47.427 自動轉格式
function writeRow_(sh, r, cols, obj) {
  sh.getRange(r, 1, 1, cols.length).setNumberFormat('@')
    .setValues([cols.map(c => obj[c] == null ? '' : String(obj[c]))]);
}
function appendRow_(name, cols, obj) {
  const sh = sheet_(name);
  writeRow_(sh, sh.getLastRow() + 1, cols, obj);
}
function findRow_(name, id) {
  const sh = sheet_(name), n = sh.getLastRow();
  if (n < 2) return -1;
  const ids = sh.getRange(2, 1, n - 1, 1).getValues().map(r => String(r[0]));
  const i = ids.indexOf(String(id));
  return i < 0 ? -1 : i + 2;
}
function upsert_(name, cols, obj) {
  const r = findRow_(name, obj.id);
  if (r < 0) appendRow_(name, cols, obj);
  else writeRow_(sheet_(name), r, cols, obj);
}
function deleteRow_(name, id) {
  const r = findRow_(name, id);
  if (r > 0) sheet_(name).deleteRow(r);
}
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}
