// LINE 批量助手。沿用正式版设置和账号账本，离线演示独立存储。
(() => {
  'use strict';

  const KEY = '__LINE_BULK_PASTE_V1__';
  if (window[KEY]) {
    alert('当前页已有助手，请完成任务后刷新，再选择一个版本。');
    return;
  }
  window[KEY] = true;

  const demo = location.protocol === 'file:';
  const storagePrefix = demo ? 'line_demo:' : '';
  let batchTotal = 0;
  let onRender = () => {};
  const DEFAULT_TEXT = '';

  // 你輸入過的文本會存在瀏覽器裡，下次開啟自動帶回
  const MSG_KEY = 'lbp_message_v1';
  function loadSavedText() {
    try {
      const v = window.localStorage.getItem(storagePrefix + MSG_KEY);
      return v === null ? DEFAULT_TEXT : v;
    } catch (e) { return DEFAULT_TEXT; }
  }
  function saveText(t) {
    try { window.localStorage.setItem(storagePrefix + MSG_KEY, t); } catch (e) {}
  }

  // 一般用途的設定讀寫
  function loadSaved(key) {
    try { return window.localStorage.getItem(storagePrefix + key) || ''; } catch (e) { return ''; }
  }
  function saveSetting(key, v) {
    try { window.localStorage.setItem(storagePrefix + key, v || ''); } catch (e) {}
  }

  const state = {
    running: false,
    paused: false,
    stop: false,
    rows: [],
    scanning: false,
    results: [],
    text: loadSavedText(),
    autoSend: false,
    filterNames: loadSaved('lbp_filter_names'),
    filterInclude: loadSaved('lbp_filter_inc'),
    filterExclude: loadSaved('lbp_filter_exc'),
    tagList: loadSaved('lbp_taglist'),
    tagName: loadSaved('lbp_tagname') || 'VIP',
    friendOnly: loadSaved('lbp_friendonly') !== '0',
    image: null,
    // ---- 禮包碼（每人一組）----
    giftCodes: [],
    giftCodesText: loadSaved('lbp_gift_codes'),
    giftTemplate: loadSaved('lbp_gift_tpl'),   // 预设空白，由使用者自行填写
    giftPairs: [],          // 锁定的配对快照 [{ idx, name, code }]
    giftLedger: [],         // 发送账本 [{ idx, name, code, uid, status, reason, at }]
    intervalSec: (function () {
      const v = parseFloat(loadSaved('lbp_interval_sec'));
      return isNaN(v) || v < 0 ? 4 : v;
    })(),                    // 每位之间的等待秒数（直接生效，不乘系数）
    pollTimer: null
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // 每位之間的等待（單位：秒，支援小數如 4.5）
  const waitBetween = () => {
    const ms = Math.max(0, Number(state.intervalSec) || 0) * 1000;
    const gate = limitGate;
    if (!gate) return sleep(ms);
    return new Promise(resolve => {
      const finish = () => { clearTimeout(timer); gate.wake = null; resolve(); };
      const timer = setTimeout(finish, ms);
      gate.wake = finish;
      if (gate.blocked || state.stop) finish();
    });
  };
  const normalize = (s) => (s || '').replace(/[\s\u200b\u200c\u200d\ufeff\u2060]/g, '');
  const textOf = (el) => (el ? (el.textContent || '').trim() : '');
  const isVisible = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  // 不上传或写入客户日志。
  function beacon() {}

  function record(rec) {
    state.results.push(rec);
    render();
    beacon('item', { item: rec });
  }

  /* ------------------------------ DOM 定位 ------------------------------ */

  function findChatButtons(root) {
    const out = [];
    for (const b of (root || document).querySelectorAll('button')) {
      const t = textOf(b);
      if (t.includes('聊天') && t.length <= 8 && isVisible(b)) out.push(b);
    }
    return out;
  }

  function rowOf(button) {
    let n = button;
    for (let i = 0; i < 10 && n && n.parentElement; i++) {
      n = n.parentElement;
      if (n.matches && n.matches('[class*="contact-chat"]')) return n;
      const r = n.getBoundingClientRect();
      if (r.width > 600 && r.height < 200 && n.querySelector('button')) return n;
    }
    return null;
  }

  // 取出這一列的所有欄位文字（依 DOM 順序）
  // 實測結構： [0]名稱  [1]標籤(如 VIP / 新增標籤)  [2]類型(好友)  [3]負責人員  [4]日期+聊天+詳情
  function cellsOfRow(row) {
    const out = [];
    const all = row.querySelectorAll('*');
    for (const el of all) {
      // 只取葉節點（自己不含其他有文字的元素），避免祖先重複計入
      let hasTextChild = false;
      for (const ch of el.children) {
        if (ch.textContent && ch.textContent.trim()) { hasTextChild = true; break; }
      }
      if (hasTextChild) continue;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t) continue;
      if (t.length > 60) continue;
      if (out[out.length - 1] === t) continue;   // 去连续重复
      out.push(t);
    }
    return out;
  }

  function nameOfRow(row) {
    const cells = cellsOfRow(row);
    return cells[0] || '(未知)';
  }

  /* ---- 标签识别：先切栏，再依「身分」归类（不硬编码任何标签值） ---- */

  // 非標籤文字的身分規則。日后遇到新的非標籤文字，只要往這裡加一行。
  const NOT_TAG_RULES = [
    { kind: 'ui',     re: /^(新增標籤|新增标签|加標籤|設定負責人員|設定負責人)$/ },
    { kind: 'status', re: /^(待處理|待处理|處理完畢|处理完毕|已處理|已完成)$/ },
    { kind: 'type',   re: /^(好友|只傳訊的用戶|只传讯的用户|群組|群组|グループ|垃圾訊息|垃圾信息)$/ },
    { kind: 'person', re: /^(tt|admin)$/i },
    { kind: 'date',   re: /^\d{4}\/\d{1,2}\/\d{1,2}/ },
    { kind: 'action', re: /^(聊天|詳情|详情)$/ }
  ];

  function classifyCell(t) {
    for (const r of NOT_TAG_RULES) {
      if (r.re.test(t)) return r.kind;
    }
    return 'tag';
  }

  // 淨化標籤欄文字 → { tags, status, type }；未知的一律保留為標籤
  function parseTagCell(text) {
    const tags = [], stat = [], typ = [];
    for (const raw of String(text || '').split(/[\s,，、]+/)) {
      const t = raw.trim();
      if (!t) continue;
      const kind = classifyCell(t);
      if (kind === 'ui' || kind === 'date' || kind === 'action' || kind === 'person') continue;
      if (kind === 'status') { if (stat.indexOf(t) < 0) stat.push(t); continue; }
      if (kind === 'type') { if (typ.indexOf(t) < 0) typ.push(t); continue; }
      if (tags.indexOf(t) < 0) tags.push(t);
    }
    return { tags: tags, status: stat.join(' '), type: typ.join(' ') };
  }

  // 一次掃描建立「欄位 → 文字」索引（效能關鍵：不可對每列重複走訪 DOM）
  function buildColIndex(row) {
    const objs = [];
    for (const el of row.querySelectorAll('*')) {
      let hasTextChild = false;
      for (const ch of el.children) {
        if (ch.textContent && ch.textContent.trim()) { hasTextChild = true; break; }
      }
      if (hasTextChild) continue;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t || t.length > 60) continue;
      let x = NaN;
      try { x = el.getBoundingClientRect().x; } catch (e) {}
      const prev = objs[objs.length - 1];
      if (prev && prev.text === t) continue;
      const newCol = !!(prev && !isNaN(x) && !isNaN(prev.x) && (x - prev.x) > 100);
      objs.push({ text: t, x: x, newCol: newCol });
    }

    const groups = [];
    let cur = null;
    for (const o of objs) {
      if (!cur || o.newCol) { cur = { texts: [], xs: [] }; groups.push(cur); }
      cur.texts.push(o.text);
      if (!isNaN(o.x)) cur.xs.push(o.x);
    }
    const texts = groups.map((g) => g.texts.join(' '));
    const spans = groups.map((g) => (g.xs.length
      ? { min: Math.min.apply(null, g.xs), max: Math.max.apply(null, g.xs) } : null));

    let tagIdx = -1;
    if (spans.some((s) => s)) {
      const addCtl = findAddTagControl(row);
      if (addCtl) {
        let ax = NaN;
        try { ax = addCtl.getBoundingClientRect().x; } catch (e) {}
        for (let i = 1; i < spans.length; i++) {
          const sp = spans[i];
          if (sp && !isNaN(ax) && ax >= sp.min - 40 && ax <= sp.max + 140) { tagIdx = i; break; }
        }
      }
      if (tagIdx < 0) {
        for (let i = 1; i < texts.length; i++) {
          const kinds = texts[i].split(' ').map(classifyCell);
          if (kinds.indexOf('tag') >= 0) { tagIdx = i; break; }
          if (kinds.indexOf('ui') >= 0) { tagIdx = i; break; }
          if (kinds.indexOf('date') >= 0 || kinds.indexOf('person') >= 0) break;
        }
      }
    }
    return { texts: texts, tagIdx: tagIdx };
  }

  function tagInfoOfRow(row) {
    let idx = null;
    try { idx = buildColIndex(row); } catch (e) { idx = null; }

    if (idx && idx.tagIdx > 0 && idx.texts[idx.tagIdx] !== undefined) {
      const parsed = parseTagCell(idx.texts[idx.tagIdx]);
      for (let i = 1; i < idx.texts.length; i++) {
        if (i === idx.tagIdx) continue;
        const p2 = parseTagCell(idx.texts[i]);
        if (p2.status && !parsed.status) parsed.status = p2.status;
        if (p2.type && !parsed.type) parsed.type = p2.type;
      }
      return parsed;
    }

    const flat = (idx && idx.texts.length) ? idx.texts : cellsOfRow(row);
    const cut = flat.slice(0, 1).concat(flat.slice(1).filter((t) => classifyCell(t) !== 'date'));
    return parseTagCell(cut.join(' '));
  }

  function tagsOfRow(row) {
    return tagInfoOfRow(row).tags.join(' ');
  }

  /* ---- 发图探测：找出聊天室的图片上传管道 ---- */

  function probeImageChannel() {
    const out = { fileInputs: [], imgButtons: [], dropHints: [], contentEditable: [], notes: [] };

    // 1) 所有 file input（LINE 通常有隱藏的 file input 負責上傳）
    for (const el of document.querySelectorAll('input[type="file"]')) {
      out.fileInputs.push({
        accept: el.getAttribute('accept') || '',
        multiple: !!el.multiple,
        hidden: el.offsetParent === null || el.getBoundingClientRect().width === 0,
        cls: (el.className || '').toString().slice(0, 60),
        id: el.id || '',
        name: el.getAttribute('name') || ''
      });
    }

    // 2) 輸入區附近的按鈕（找圖片鈕）
    const composers = [];
    for (const sel of ['textarea-ex', '[placeholder*="傳送"]', '[contenteditable]']) {
      for (const el of document.querySelectorAll(sel)) {
        const r = el.getBoundingClientRect();
        if (r.width > 150 && r.top > window.innerHeight * 0.5) composers.push(el);
      }
    }
    for (const comp of composers) {
      // 往上找整個輸入區容器
      let box = comp;
      for (let i = 0; i < 6 && box && box.parentElement; i++) box = box.parentElement;
      if (!box) continue;
      for (const b of box.querySelectorAll('button, a, [role="button"], i, span[class*="icon"]')) {
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        out.imgButtons.push({
          tag: b.tagName,
          text: (b.textContent || '').trim().slice(0, 12),
          cls: (b.className || '').toString().slice(0, 70),
          title: b.getAttribute('title') || '',
          aria: b.getAttribute('aria-label') || '',
          icon: b.className ? String(b.className).slice(0, 40) : '',
          x: Math.round(r.x), y: Math.round(r.y)
        });
      }
      break;   // 只看第一个输入区
    }

    // 3) contenteditable 是否可直接吃貼上的圖片
    out.notes.push('若 fileInputs 为空，代表图片上传可能绑在按钮点击时才动态建立');

    return out;
  }

  function scanRows() {
    const rows = [];
    let idx = 0;
    for (const btn of findChatButtons(document)) {
      const row = rowOf(btn);
      if (!row) continue;
      idx += 1;
      const name = nameOfRow(row);
      let tags = '', status = '', type = '', date = '';
      try { const ti = tagInfoOfRow(row); tags = ti.tags.join(' '); status = ti.status; type = ti.type; } catch (e) {}
      try { date = dateOfRow(row); } catch (e) {}
      rows.push({ idx, name, tags, status, type, date, button: btn, row });
    }
    return rows;
  }

  // 從這一列讀「最近聊天日期」
  function dateOfRow(row) {
    const r = /(\d{4})\/(\d{1,2})\/(\d{1,2})/;
    for (const c of cellsOfRow(row)) {
      const m = c.match(r);
      if (m) return m[1] + '/' + m[2] + '/' + m[3];
    }
    const m = textOf(row).match(r);
    return m ? m[1] + '/' + m[2] + '/' + m[3] : '';
  }

  // 找出這一列「新增標籤 / 標籤」的控件（為批次加標籤做準備）
  // 產生 CSV 並下載（先試 blob 下載；失敗則開新視窗／複製到剪貼板）
  function downloadCsv(filename, header, rows) {
    const esc = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const lines = [header.map(esc).join(',')].concat(rows.map((r) => r.map(esc).join(',')));
    const csv = '\ufeff' + lines.join('\r\n');

    let blobUrl = '';
    try {
      blobUrl = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      a.style.display = 'none';
      document.documentElement.appendChild(a);
      a.click();
      setTimeout(() => {
        try { document.documentElement.removeChild(a); } catch (e) {}
        try { URL.revokeObjectURL(blobUrl); } catch (e) {}
      }, 1500);
      return { ok: true, how: 'blob', chars: csv.length };
    } catch (e) {
      // 備援 1：開新視窗（data URI）
      try {
        const w = window.open('data:text/csv;charset=utf-8,' + encodeURIComponent(csv), '_blank');
        if (w) return { ok: true, how: 'window', chars: csv.length };
      } catch (e2) {}
      // 備援 2：複製到剪貼板，讓你手動貼到 Excel
      try {
        const ta = document.createElement('textarea');
        ta.value = csv;
        ta.style.cssText = 'position:fixed;left:-9999px;';
        document.documentElement.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.documentElement.removeChild(ta);
        return { ok: true, how: 'clipboard', chars: csv.length };
      } catch (e3) {}
      return { ok: false, error: e.message, chars: csv.length };
    }
  }

  function stampText() {
    const d = new Date();
    const p = (n) => (n < 10 ? '0' + n : '' + n);
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }

  // 匯出「聯絡人名單」：姓名 / 標籤 / 最近聊天日期 / 是否會發送
  function exportContacts(contacts = state.rows) {
    if (!state.rows.length) {
      log('⚠ 名单是空的：请先扫描联系人再导出。');
      return 0;
    }
    const rows = contacts.map((r) => [
      r.idx,
      r.name,
      (r.tags || '').trim(),
      (r.type || '').trim(),
      (r.status || '').trim(),
      r.date || (r.row ? dateOfRow(r.row) : ''),
      passesFilter(r) ? '会发送' : '跳过'
    ]);
    const fn = 'LINE联系人_' + stampText() + '.csv';
    const res = downloadCsv(
      fn,
      ['#', '联系人姓名', '标签', '类型', '状态', '最近聊天日期', '依目前筛选'],
      rows
    );
    if (res.ok) {
      log('已导出 ' + rows.length + ' 位 → ' + fn + '（方式：' + res.how + '，' + res.chars + ' 字元）');
      if (res.how === 'clipboard') log('  ⚠ 无法自动下载，内容已复制到剪贴板，请贴到 Excel。');
      const kinds = {};
      for (const r of state.rows) {
        for (const t of String(r.tags || '').split(/\s+/)) { if (t) kinds[t] = (kinds[t] || 0) + 1; }
      }
      const klist = Object.keys(kinds).sort((a, b) => kinds[b] - kinds[a]);
      log('  读到的标签种类：' + (klist.length ? klist.map((k) => k + '(' + kinds[k] + ')').join('、') : '（无）'));
      if (klist.length > 12) log('  ⚠ 标签种类偏多，请确认是否有非标签文字被读进来');
      const colStats = {};
      for (const r of state.rows.slice(0, 10)) {
        try {
          const g = buildColIndex(r.row);
          const key = '栏数' + g.texts.length + '/标签栏#' + g.tagIdx;
          colStats[key] = (colStats[key] || 0) + 1;
        } catch (e) {}
      }
      log('  栏位切割（前 10 列）：' +
          (Object.keys(colStats).map((k) => k + '×' + colStats[k]).join('，') || '无法判定'));
      const st = {}, ty = {};
      for (const r of state.rows) {
        if (r.status) st[r.status] = (st[r.status] || 0) + 1;
        if (r.type) ty[r.type] = (ty[r.type] || 0) + 1;
      }
      log('  状态分布：' + (Object.keys(st).map((k) => k + '(' + st[k] + ')').join('、') || '（无）'));
      log('  类型分布：' + (Object.keys(ty).map((k) => k + '(' + ty[k] + ')').join('、') || '（无）'));
    } else {
      log('✗ 导出失败：' + (res.error || '未知错误'));
    }
    return rows.length;
  }

  // 匯出「批次執行結果」
  function exportResults() {
    if (!state.results.length) {
      log('⚠ 还没有批次结果可导出（请先跑一次批次）。');
      return 0;
    }
    const rows = state.results.map((r) => [r.idx, r.name, r.status, r.reason]);
    const fn = 'LINE发送结果_' + stampText() + '.csv';
    const res = downloadCsv(fn, ['#', '联系人', '状态', '原因'], rows);
    if (res.ok) {
      log('已导出批次结果 ' + rows.length + ' 笔 → ' + fn + '（方式：' + res.how + '）');
    } else {
      log('✗ 导出失败：' + (res.error || '未知错误'));
    }
    return rows.length;
  }

  /* ---------------------- 礼包码（每人一组） ---------------------- */

  // 一行一個。保留前導零與字母，一律當字串處理（絕不轉數字）。
  function parseCodes(text) {
    return String(text || '')
      .split(/[\r\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  // 回傳重複出現的碼（同一碼給兩人 = 資料錯誤）
  function findDuplicateCodes(codes) {
    const seen = {};
    const dup = [];
    for (const c of (codes || [])) {
      if (seen[c]) { if (dup.indexOf(c) < 0) dup.push(c); }
      seen[c] = true;
    }
    return dup;
  }

  // 產生配對表：名單由上往下，依序取碼。
  // rows 需為 [{ idx, name }]；碼不足時后面的人不配對。
  function buildGiftPairs(codes, rows) {
    const list = codes || [];
    const people = rows || [];
    const pairs = [];
    const unpaired = [];
    const limit = Math.min(list.length, people.length);
    for (let i = 0; i < limit; i++) {
      pairs.push({ idx: people[i].idx, name: people[i].name, code: list[i] });
    }
    for (let i = limit; i < people.length; i++) {
      unpaired.push({ idx: people[i].idx, name: people[i].name });
    }
    const unused = list.slice(limit);
    return { pairs: pairs, unpaired: unpaired, unused: unused };
  }

  // 把碼套進模板；沒有 {CODE} 佔位符就接在結尾
  function renderGiftMessage(tpl, code) {
    const t = String(tpl == null ? '' : tpl);
    const c = String(code == null ? '' : code);
    if (t.indexOf('{CODE}') >= 0) return t.split('{CODE}').join(c);
    return t ? (t + c) : c;
  }

  // 解析 UID 對照表：支援 CSV / TSV / 空白分隔，自動判斷哪一欄是 UID
  // 回傳 { map: {名稱: UID}, rows: [[名稱, UID]...], skipped: n }
  // 禮包碼帳本持久化（崩潰／重新整理后可續跑）
  const accountScope = () => (location.pathname.match(/^\/[^/]+/) || [location.pathname])[0];
  const account = accountScope();
  const GIFT_KEY = 'lbp_gift_state_v2:' + account;
  // 原地只读归档，保留原始 JSON 以便回滚，不把未知账号的记录混入任何游戏。
  function legacyArchive() {
    try {
      const raw = window.localStorage.getItem(storagePrefix + 'lbp_gift_state_v1');
      if (!raw) return { rows: [], codes: new Set() };
      const { ledger } = JSON.parse(raw);
      if (!Array.isArray(ledger) || ledger.some(r => !r || !String(r.code ?? '').trim()))
        throw new Error('无法识别旧版记录');
      const rows = convertLedger(ledger, 0);
      const codes = new Set(rows.filter(r => r.status !== '仅填入' &&
        !/已填入[，, ]*未(?:送出|发送|發送)/.test(r.reason || '')).map(r => String(r.code).trim()));
      return { rows, codes };
    } catch {
      return { rows: [], error: true };
    }
  }
  let lockedCodes = '';
  let lockedTemplate = '';
  let lockedFilter = '';
  const previous = loadGiftState();
  // 回滚时旧版也必须识别待核对记录，磁盘沿用旧状态，界面使用简体。
  const ledgerStatuses = [['待核對','待核对'], ['僅填入','仅填入'], ['失敗','失败']];
  function convertLedger(records, from) {
    return records.map(r => {
      const pair = ledgerStatuses.find(p => p[from] === r.status);
      return pair ? { ...r, status: pair[1-from] } : r;
    });
  }
  if (previous && Array.isArray(previous.ledger)) state.giftLedger = convertLedger(previous.ledger, 0);
  // 重新整理后必須重新預覽，不能直接對上一次的名單發送。
  function pendingGifts(pairs, ledger, test) {
    const subset = test ? pairs.slice(0, 3) : pairs;
    return subset.filter(p => !ledger.some(r => r.name === p.name && r.code === p.code &&
      (r.status === '成功' || r.status === '待核对')));
  }

  function saveGiftState() {
    try {
      window.localStorage.setItem(storagePrefix + GIFT_KEY, JSON.stringify({
        at: new Date().toISOString(),
        template: state.giftTemplate,
        pairs: state.giftPairs,
        ledger: convertLedger(state.giftLedger, 1)
      }));
      return true;
    } catch (e) { log('⚠ 账本无法储存，请导出并核对后再继续'); return false; }
  }

  function loadGiftState() {
    try {
      const raw = window.localStorage.getItem(storagePrefix + GIFT_KEY);
      if (!raw) return null;
      const o = JSON.parse(raw);
      if (!o || !Array.isArray(o.pairs)) return null;
      return o;
    } catch (e) {
      return null;
    }
  }

  function clearGiftState() {
    try { window.localStorage.removeItem(storagePrefix + GIFT_KEY); } catch (e) {}
  }

  // 帳本裡已成功處理過的名稱（續跑時跳過）
  function giftDoneNames(ledger) {
    const done = Object.create(null);
    for (const r of (ledger || [])) {
      if (r && r.status === '成功') done[r.name] = true;
    }
    return done;
  }

  // 匯出最終對照表：禮包碼 / LINE名稱 / UID / 時間 / 狀態
  function exportGiftReport(archived = false) {
    const ledger = archived ? legacyArchive().rows : state.giftLedger;
    if (!ledger.length) {
      log('⚠ 还没有发送记录可导出。');
      return 0;
    }
    const rows = ledger.map((r) => [
      r.code || '',
      r.name || '',
      (r.uid || ''),            // UID 栏位保留但留空，供你事后自行填写
      r.at || '',
      r.status || '',
      r.reason || ''
    ]);
    const okN = ledger.filter((r) => r.status === '成功').length;
    const ngN = ledger.filter((r) => r.status === '失败').length;
    rows.push([]);
    rows.push(['统计', '成功 ' + okN, '失败 ' + ngN, '共 ' + ledger.length, '', '']);
    const fn = (archived ? '旧版归档_游戏未知_' : '礼包码对照表_') + stampText() + '.csv';
    const res = downloadCsv(fn, ['礼包码', 'LINE名称', 'UID', '发送时间', '状态', '失败原因'], rows);
    if (res.ok) {
      log('已导出对照表：' + ledger.length + ' 笔 → ' + fn + '（成功 ' + okN + ' / 失败 ' + ngN + '）');
    } else {
      log('✗ 导出失败：' + (res.error || '未知错误'));
    }
    return rows.length;
  }

  /* ------------------------------ 筛选 ------------------------------ */

  // "a|b|c" → ['a','b','c']（支援半形、全形逗號與頓號）
  function splitTerms(s) {
    return (s || '').split(/[|,，、]/).map((x) => x.trim()).filter(Boolean);
  }

  // 受限類型：LINE 的「只傳訊的用戶」無法接收主動訊息，
  // 即使掛了 VIP 標籤也不能發送（官方帳號無法對其發起聊天）。
  const RESTRICTED_TYPES = ['只傳訊的用戶', '只传讯的用户'];

  function isRestricted(entry) {
    const t = String(entry && entry.type ? entry.type : '');
    if (!t) return false;
    for (const r of RESTRICTED_TYPES) {
      if (t.indexOf(r) >= 0) return true;
    }
    return false;
  }

  // 關鍵字比對範圍：名稱 + 標籤 + 類型（類型可被關鍵字命中，但受限者一律排除）
  // 在指定欄位中比對關鍵字（任一命中即算通過）
  function matchesIn(fields, terms) {
    if (!terms.length) return false;
    const hay = fields.map((s) => String(s || '')).join(' ').toLowerCase();
    for (const t of terms) {
      if (hay.indexOf(t.toLowerCase()) >= 0) return true;
    }
    return false;
  }

  // 「只發給」只比對標籤與類型（名稱改由下面的名稱清單負責）
  function matchesAny(entry, terms) {
    return matchesIn([entry.tags, entry.type], terms);
  }

  // 名稱清單：一行一個（也支援逗號／頓號）。用「精確比對」避免部分命中 —
  // 例：清單有 s1.abc 時，s1.abcdef 不該被選中。
  function parseNameList(text) {
    if (text == null) return [];
    return String(text)
      .split(/[\r\n,，、]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function matchesNames(entry, names) {
    const mine = String(entry && entry.name ? entry.name : '').trim();
    if (!mine) return false;
    for (const n of names) {
      if (mine === n) return true;
    }
    return false;
  }

  // 名稱清單比對：只比對 LINE 名稱
  function matchesName(entry, terms) {
    return matchesIn([entry.name], terms);
  }

  function passesFilter(entry) {
    // 規則 1（強制）：只傳訊的用戶不發，即使有 VIP
    if (isRestricted(entry)) return false;
    // 規則 2：只發給「好友」＋有標籤者（可在下方開關關閉）
    if (state.friendOnly) {
      if (String(entry.type || '').indexOf('好友') < 0) return false;
      if (!String(entry.tags || '').trim()) return false;
    }
    // 規則 3：名稱清單（填了＝只發給名單內的人，精確比對整串名稱）
    const names = parseNameList(state.filterNames);
    if (names.length && !matchesNames(entry, names)) return false;
    // 規則 4：標籤／類型白名單與黑名單
    const inc = splitTerms(state.filterInclude);
    const exc = splitTerms(state.filterExclude);
    if (inc.length && !matchesAny(entry, inc)) return false;   // 白名单：必须命中
    // 黑名單：命中即排除（名稱、標籤、類型都算，方便直接排除某個人）
    if (exc.length && (matchesAny(entry, exc) || matchesName(entry, exc))) return false;
    return true;
  }

  // 統計篩選結果（只回數字，不列人名）
  // 分類順序與 passesFilter 一致，所以「第一位失敗的原因」就是它被排除的原因
  function filterStats(rows) {
    const s = {
      total: rows.length, pass: 0, drop: 0,
      byRestricted: 0, byFriendOrTag: 0, byNames: 0, byInclude: 0, byExclude: 0
    };
    const inc = splitTerms(state.filterInclude);
    const exc = splitTerms(state.filterExclude);
    const nameList = parseNameList(state.filterNames);
    for (const r of rows) {
      if (isRestricted(r)) { s.drop++; s.byRestricted++; continue; }
      if (state.friendOnly) {
        if (String(r.type || '').indexOf('好友') < 0 || !String(r.tags || '').trim()) {
          s.drop++; s.byFriendOrTag++; continue;
        }
      }
      if (nameList.length && !matchesNames(r, nameList)) { s.drop++; s.byNames++; continue; }
      if (inc.length && !matchesAny(r, inc)) { s.drop++; s.byInclude++; continue; }
      if (exc.length && (matchesAny(r, exc) || matchesName(r, exc))) { s.drop++; s.byExclude++; continue; }
      s.pass++;
    }
    return s;
  }

  function applyFilter(rows) {
    return rows.filter(passesFilter);
  }

  /* --------------------- 自动滚动载入整份清单 --------------------- */
  /* ---------------------------- 批次加标签 ---------------------------- */


  function parseTagList(text) {
    return String(text || '')
      .split(/[\r\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  // 標籤名稱可一次填多個，用 , ， 、 | 分隔（例：繁體,英語）
  function parseTagNames(text) {
    return String(text || '')
      .split(/[|,，、]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((t, i, a) => a.indexOf(t) === i);
  }

  // 找出「新增標籤」控件（標籤欄裡可點的那個）
  // 找出「新增標籤」控件：必須取最內層可點元素（<A>），
  // 不能取外層容器（否則點到空白處，完全沒反應）
  function findAddTagControl(row) {
    // 快速路徑：直接找 class 帶 btn / text-info 的連結（實測「新增標籤」是 <A class="btn px-0 text-info">）
    // 只在這一列的子樹中找，成本 O(k)，不像逐元素掃描那樣 O(n²)
    for (const sel of ['a.btn', 'button.btn', 'a[class*="text-info"]', '[class*="tag"] a', '[class*="tag"] button']) {
      let list = [];
      try { list = row.querySelectorAll(sel); } catch (e) { continue; }
      for (const el of list) {
        const t = textOf(el);
        if (!t || t.length > 30) continue;
        if (!/新增標籤|新增标签|加標籤/.test(t)) continue;
        let r;
        try { r = el.getBoundingClientRect(); } catch (e) { continue; }
        if (r.width > 0 && r.height > 0) return el;
      }
    }
    // 慢速路徑（版面不同時的備援）
    let best = null;
    let bestArea = Infinity;
    for (const el of row.querySelectorAll('*')) {
      const t = textOf(el);
      if (!t || t.length > 30) continue;
      if (!/新增標籤|新增标签|加標籤/.test(t)) continue;
      let r;
      try { r = el.getBoundingClientRect(); } catch (e) { continue; }
      if (r.width <= 0 || r.height <= 0) continue;
      if (r.width > 200) continue;                 // 太宽＝容器，跳过
      const isClickable = (el.tagName === 'A' || el.tagName === 'BUTTON' ||
                           el.getAttribute('role') === 'button' ||
                           (el.className || '').toString().indexOf('btn') >= 0);
      const area = r.width * r.height;
      if (isClickable) {
        if (area < bestArea) { bestArea = area; best = el; }
      } else if (!best && area < bestArea) {
        bestArea = area; best = el;
      }
    }
    return best;
  }

  function findByText(re, scope) {
    const root = scope || document;
    for (const el of root.querySelectorAll('button, a, [role="button"]')) {
      const t = textOf(el);
      if (!t || t.length > 20) continue;
      if (re.test(t)) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return el;
      }
    }
    return null;
  }

  function tagRegex(tag) {
    // 標籤名稱可能是多個（用 , ， 、 | 分隔）；驗證以第一個為準
    const first = (typeof parseTagNames === 'function' ? parseTagNames(tag)[0] : '') || String(tag || '').trim();
    return new RegExp('(^|[\\s,，])' + first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[\\s,，])', 'i');
  }

  // 取標籤編輯彈窗（實測 class 含 pc-chat-tag-edit-modal）
  function tagDialog() {
    for (const sel of ['[class*="pc-chat-tag-edit-modal"]', '[class*="tag-edit-modal"]']) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  // 取彈窗內的標籤輸入框（實測 placeholder = 輸入標籤）
  function tagDialogInput(dlg) {
    const scope = dlg || document;
    let el = scope.querySelector('input[placeholder="輸入標籤"],input[placeholder="输入标签"]');
    if (el) return el;
    // 退而求其次：彈窗內第一個可見的 text input
    for (const i of scope.querySelectorAll('input[type="text"], input:not([type])')) {
      const r = i.getBoundingClientRect();
      if (r.width > 60 && r.height > 10) return i;
    }
    return null;
  }

  function tagDialogSaveButton(dlg) {
    const scope = dlg || document;
    for (const b of scope.querySelectorAll('button, [role="button"], a')) {
      const t = textOf(b).trim();
      if (/^(儲存|存储|存儲|保存|确定|確定|確認|OK|Save)$/i.test(t)) {
        const r = b.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return b;
      }
    }
    return null;
  }

  async function waitFor(fn, timeoutMs, step) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeoutMs || 4000)) {
      let v = null;
      try { v = fn(); } catch (e) {}
      if (v) return v;
      await sleep(step || 150);
    }
    return null;
  }

  // 為單一聯絡人加上標籤（照實測流程：新增標籤 → 輸入 → Enter → 儲存）
  async function addTagToRow(entry, tag) {
    const steps = [];
    const findRow = () => {
      const hits = scanRows().filter(r => r.name === entry.name);
      if (hits.length > 1) throw new Error('同名联系人，已跳过');
      return hits[0];
    };

    let target = findRow();
    if (!target) {
      const c2 = findScrollContainer();
      for (let i = 0; i < 120 && !target && c2; i++) {
        if (state.stop) return { ok: false, steps, reason: '已停止' };
        const next = i ? Math.min(c2.scrollHeight - c2.clientHeight, c2.scrollTop + c2.clientHeight * 0.9) : 0;
        if (i && next <= c2.scrollTop) break;
        c2.scrollTop = next;
        c2.dispatchEvent(new Event('scroll', { bubbles: true }));
        await sleep(350);
        target = findRow();
      }
    }
    if (!target) return { ok: false, steps, reason: '清单中找不到这位联系人' };

    const tagNames = missingTags(target, tag);
    if (!tagNames.length) {
      return { ok: true, steps: ['已有标签，跳过'], reason: '' };
    }

    target.row.scrollIntoView({ block: 'center' });
    await sleep(150);

    // 保險：若上一位留下未關閉的彈窗，先關掉
    let stale = tagDialog();
    if (stale) {
      const cancel = findByText(/^(取消|关闭|关闭|Cancel)$/i);
      if (cancel) { cancel.click(); await sleep(400); }
      if (tagDialog()) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true })); await sleep(400); }
    }

    target = findRow();
    if (!target || !target.row.isConnected) throw new Error('联系人列已变动');
    if (accountScope() !== account) throw new Error('账号已变动');
    const add = findAddTagControl(target.row);
    if (!add) return { ok: false, steps, reason: '找不到「新增标签」控件' };
    add.click();
    steps.push('点新增标签');

    const dlg = await waitFor(() => tagDialog(), 4000);
    if (!dlg) return { ok: false, steps, reason: '标签弹窗没出现（等 4 秒）' };
    steps.push('弹窗已出现');

    const input = await waitFor(() => tagDialogInput(tagDialog()), 3000);
    if (!input) return { ok: false, steps, reason: '弹窗内找不到输入框' };
    // 逐一輸入每個標籤（支援一次加多個）

    const kopt = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
    for (let ti = 0; ti < tagNames.length; ti++) {
      const one = tagNames[ti];
      const inp = (ti === 0) ? input : await waitFor(() => tagDialogInput(tagDialog()), 2500);
      if (!inp) { steps.push('第 ' + (ti + 1) + ' 个标签找不到输入框'); break; }
      inp.focus();
      inp.value = one;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      steps.push('输入 ' + one);
      await sleep(300);
      inp.dispatchEvent(new KeyboardEvent('keydown', kopt));
      inp.dispatchEvent(new KeyboardEvent('keypress', kopt));
      inp.dispatchEvent(new KeyboardEvent('keyup', kopt));
      steps.push('按 Enter');
      await sleep(500);
    }

    const save = await waitFor(() => tagDialogSaveButton(tagDialog()), 3000);
    if (!save) return { ok: false, steps, reason: '找不到「储存」按钮' };
    save.click();
    steps.push('点储存');

    const closed = await waitFor(() => (tagDialog() ? null : true), 4000);
    if (!closed) {
      // 嘗試補救：再點一次儲存或按 Esc
      const s2 = tagDialogSaveButton(tagDialog());
      if (s2) { s2.click(); await sleep(600); }
      if (tagDialog()) return { ok: false, steps, reason: '储存后弹窗仍未关闭' };
    }
    steps.push('弹窗已关闭');
    await sleep(400);

    for (let i = 0; i < 8; i++) {
      const after = findRow();
      if (after && !missingTags(after, tag).length) {
        const saved = state.rows.find(r => r.name === entry.name);
        if (saved) saved.tags = after.tags;
        return { ok: true, steps, reason: '' };
      }
      await sleep(300);
    }
    return { ok: false, steps, reason: '已储存，未能确认全部标签，请核对' };
  }

  function missingTags(row, tag) {
    return parseTagNames(tag).filter(t => !tagRegex(t).test(row.tags || ''));
  }

  function planTags(rows, filtered, manual, tag) {
    const names = [...new Set(manual.length ? manual : filtered.map(r => r.name))];
    const plan = { names, pending: [], already: [], missing: [], ambiguous: [] };
    for (const name of names) {
      const hits = rows.filter(r => r.name === name);
      if (!hits.length) plan.missing.push(name);
      else if (hits.length > 1 || hits[0].ambiguous) plan.ambiguous.push(name);
      else if (missingTags(hits[0], tag).length) plan.pending.push(name);
      else plan.already.push(name);
    }
    return plan;
  }

  async function runTagBatch(names, tag) {
    if (state.running) return;
    batchTotal = names.length;
    state.running = true;
    state.paused = false;
    state.stop = false;
    state.results = [];
    render();

    const missing = [];
    log('开始加标签：' + names.length + ' 位，标签「' + tag + '」');

    for (let i = 0; i < names.length; i++) {
      if (state.stop) break;
      while (state.paused && !state.stop) await sleep(300);
      if (state.stop) break;
      const name = names[i];
      showProcessing({idx:i + 1, name});
      let rec;
      try {
        const r = await addTagToRow({ idx: i + 1, name: name }, tag);
        if (!r.ok) missing.push(name);
        rec = {
          idx: i + 1, name: name,
          status: r.ok ? '成功' : '失败',
          reason: r.reason ? r.reason : ('已加标签（' + r.steps.join(' → ') + '）')
        };
      } catch (err) {
        rec = { idx: i + 1, name: name, status: '失败', reason: (err && err.message) || String(err) };
      }
      record(rec);
      await sleep(250);
    }

    state.running = false;
    const ok = state.results.filter((r) => r.status === '成功').length;
    log('加标签结束：成功 ' + ok + ' / 失败 ' + (state.results.length - ok));
    if (missing.length) log('⚠ 有 ' + missing.length + ' 位目前找不到：' + missing.slice(0, 5).join('、'));
    beacon('tagdone', {
      total: names.length, ok: ok, fail: state.results.length - ok, missing: missing.slice(0, 30)
    });
    render();
  }


  // 找出「聯絡人清單」的可捲動容器：
  // 只考慮畫面左側（聯絡人清單在左半邊），避免誤選右側的聊天訊息區
  function findScrollContainer() {
    let best = null;
    let bestRange = 0;
    const limitX = window.innerWidth * 0.6;
    for (const el of document.querySelectorAll('div, main, section, ul, table')) {
      const rect = el.getBoundingClientRect();
      if (rect.left > limitX || rect.width < 300) continue;   // 不在左半边就跳过
      const canScroll =
        el.scrollHeight - el.clientHeight > 40 &&
        el.clientHeight > 200;
      if (!canScroll) continue;
      const cs = getComputedStyle(el);
      if (cs.overflowY !== 'auto' && cs.overflowY !== 'scroll') continue;
      const range = el.scrollHeight - el.clientHeight;
      if (range > bestRange) { bestRange = range; best = el; }
    }
    return best;
  }

  function uniqueNames() {
    const seen = {};
    let n = 0;
    for (const r of scanRows()) {
      if (!seen[r.name]) { seen[r.name] = true; n++; }
    }
    return n;
  }

  // 反复掃描直到名單不再成長
  // 實測發現：這個頁面每次「重新查詢」才會多載入一批（20 位），捲動本身不會觸發。
  // 所以做法是「掃描 → 等 → 再掃描」，累積去重，直到連續數輪不再增加。
  async function scanUntilStable(opts) {
    const maxPasses = (opts && opts.maxPasses) || 2;    // 总轮数上限（预设就只跑 2 轮）
    const pauseMs = (opts && opts.pauseMs) || 3000;
    const patience = (opts && opts.patience) || 1;      // 连续几轮没新增就提前停

    const collected = new Map();
    const trace = [];
    const t0 = Date.now();
    const maxMs = (opts && opts.maxMs) || 8 * 60 * 1000;   // 总时间上限，避免跑太久

    function harvest() {
      const visible = new Set();
      for (const r of scanRows()) {
        if (visible.has(r.name)) collected.get(r.name).ambiguous = true;
        visible.add(r.name);
        if (!collected.has(r.name)) collected.set(r.name, { idx: collected.size + 1, name: r.name, tags: r.tags, status: r.status, type: r.type, date: r.date });
      }
    }

    let stable = 0;
    let passes = 0;

    for (let i = 0; i < maxPasses; i++) {
      if (Date.now() - t0 > maxMs) { log('  （已达时间上限，停止载入）'); break; }
      passes = i + 1;
      const before = collected.size;

      // 每一輪都做一次完整捲動（同時也能觸發部分 lazy-load）
      const pass = await scrollLoadAll({ maxRounds: 120, settle: 400 });
      // 捲回頂端后其餘列可能卸載，合併整輪快照。
      for (const row of pass.collected) {
        if (!collected.has(row.name)) collected.set(row.name, { ...row, idx: collected.size + 1 });
        else if (row.ambiguous) collected.get(row.name).ambiguous = true;
      }
      harvest();

      const after = collected.size;
      trace.push({ pass: passes, before: before, after: after });
      log('  第 ' + passes + ' 轮：' + before + ' → ' + after + ' 位');

      if (after > before) {
        stable = 0;
      } else {
        stable++;
        if (stable >= patience) break;   // 连续数轮都没新增 → 完成
      }
      await sleep(pauseMs);              // 等待下一批载入
    }

    return { ok: true, passes: passes, collected: [...collected.values()], names: collected.size, trace: trace };
  }

  // 反复捲到底，並在過程中累積名單
  // 注意：清單是「虛擬化」的 —— 捲回頂端后下方列會被卸載，
  // 所以必須邊捲邊收集，不能等捲完才數。
  async function scrollLoadAll(opts) {
    const maxRounds = (opts && opts.maxRounds) || 120;
    const settle = (opts && opts.settle) || 700;
    const container = findScrollContainer();
    if (!container) return { ok: false, reason: '找不到可滚动的清单容器', rounds: 0, collected: [], trace: [] };

    const collected = new Map();   // name -> { idx, name }
    const trace = [];

    // 暖機：剛載入頁面時，清單容器的高度還沒長出來（scrollHeight 偏小），
    // 此時「已到底」會誤判，導致只收到第一段就結束。
    // 先反复試捲，直到 scrollHeight 連續兩次不再變化。
    let warmStable = 0;
    let warmRounds = 0;
    let lastH = -1;
    const warmStart = Date.now();
    while (warmStable < 2 && warmRounds < 20 && Date.now() - warmStart < 6000) {
      warmRounds++;
      const h = container.scrollHeight;
      if (h === lastH) { warmStable++; } else { warmStable = 0; lastH = h; }
      container.scrollTop = Math.min(h, container.scrollTop + Math.max(300, container.clientHeight));
      container.dispatchEvent(new Event('scroll', { bubbles: true }));
      await sleep(300);
    }
    container.scrollTop = 0;
    container.dispatchEvent(new Event('scroll', { bubbles: true }));
    await sleep(400);
    const heightAfterWarmup = container.scrollHeight;

    function harvest() {
      const visible = new Set();
      for (const r of scanRows()) {
        if (visible.has(r.name)) collected.get(r.name).ambiguous = true;
        visible.add(r.name);
        if (!collected.has(r.name)) collected.set(r.name, { idx: collected.size + 1, name: r.name, tags: r.tags, status: r.status, type: r.type, date: r.date });
      }
    }

    harvest();   // 先收目前渲染中的

    let stuck = 0;
    let rounds = 0;
    let lastTop = -1;
    let everScrolled = false;

    for (let i = 0; i < maxRounds; i++) {
      rounds = i + 1;
      const beforeCount = collected.size;
      const beforeTop = container.scrollTop;

      // 逐步往下捲（一次跳到底對虛擬清單常常無效）
      const step = Math.max(1, Math.floor(container.clientHeight * 0.9));
      container.scrollTop = Math.min(container.scrollHeight, container.scrollTop + step);
      container.dispatchEvent(new Event('scroll', { bubbles: true }));
      await sleep(settle);
      harvest();

      const top = container.scrollTop;
      const maxTop = container.scrollHeight - container.clientHeight;
      const atBottom = top >= maxTop - 8;
      if (Math.abs(top - beforeTop) > 1) everScrolled = true;

      trace.push({ r: rounds, top: top, scrollH: container.scrollHeight, clientH: container.clientHeight, names: collected.size, atBottom: atBottom });
      if (trace.length > 12) trace.shift();

      // 只有「已經到底」且連續幾輪都沒有新名字，才真的結束
      if (atBottom && collected.size === beforeCount) {
        stuck++;
        if (stuck >= 3) break;
      } else {
        stuck = 0;
      }

      // 位置完全沒動、也沒新名字 → 可能捲錯容器
      if (top === lastTop && collected.size === beforeCount) {
        stuck++;
        if (stuck >= 4) break;
      }
      lastTop = top;
    }

    // 捲回頂端（名單已在手上，不怕卸載）
    container.scrollTop = 0;
    container.dispatchEvent(new Event('scroll', { bubbles: true }));
    await sleep(400);

    const last = trace[trace.length - 1] || {};
    return {
      ok: true,
      rounds: rounds,
      warmRounds: warmRounds,
      heightAfterWarmup: heightAfterWarmup,
      reachedBottom: !!last.atBottom,
      everScrolled: everScrolled,
      collected: [...collected.values()],
      names: collected.size,
      trace: trace
    };
  }

  // 只检查 LINE 页面，助手在独立的 Shadow DOM 中。提示消失不等于解除。
  function isChatLimit(text) {
    const t = String(text || '').replace(/[\s\u200b，,。！!：:]/g, '')
      .replace(/達/g,'达').replace(/時/g,'时').replace(/間/g,'间').replace(/內/g,'内')
      .replace(/發/g,'发').replace(/傳/g,'传').replace(/訊/g,'讯').replace(/數/g,'数')
      .replace(/請/g,'请').replace(/後/g,'后').replace(/試/g,'试').replace(/暫/g,'暂');
    return /已达短时间内可(?:发|传)送的(?:讯息|消息|信息)数量上限/.test(t) ||
      /短时间内.{0,12}(?:发|传)送.{0,8}(?:过多|過多|上限).{0,20}(?:限制聊天|聊天.{0,6}限制|稍后再试|稍后再尝试)/.test(t);
  }

  function hasLimitNotice(node) {
    const el = node.nodeType === 3 ? node.parentElement : node;
    if (!el || !el.isConnected || !el.textContent?.includes('短')) return false;
    const walker = el.ownerDocument.createTreeWalker(el, 4);
    for (let item = walker.nextNode(); item; item = walker.nextNode()) {
      if (!item.data.includes('短')) continue;
      let box = item.parentElement;
      if (box.closest('script,style,textarea,input,textarea-ex,[contenteditable],#lbp-host,[role="log"],.chat-message,.message-bubble')) continue;
      for (let depth = 0; box && depth < 5; depth++,box = box.parentElement) {
        if (box.textContent.length > 400) break;
        if (!isChatLimit(box.textContent) || !isVisible(box)) continue;
        if (box.checkVisibility && !box.checkVisibility({visibilityProperty:true,opacityProperty:true})) continue;
        if (isChatLimit(box.innerText || box.textContent)) return true;
      }
    }
    return false;
  }

  let limitGate = null;
  function latchLimit() {
    const gate = limitGate;
    if (!gate || gate.blocked || state.stop) return;
    gate.blocked = true;
    gate.wake?.();
    state.paused = true;
    const root = logEl.getRootNode();
    root.getElementById('records').open = true;
    root.getElementById('retrylimit').checked = false;
    log('检测到消息限制，已暂停。请核对第 ' + gate.entry.idx + ' 位聊天记录。解除后点「核对填入」。', true);
    render();
    logEl.scrollTop = logEl.scrollHeight;
  }

  function checkLimit() {
    if (!limitGate) return;
    if (limitGate.blocked) throw new Error('已暂停或停止');
  }
  async function actionSleep(ms) {
    await sleep(ms);
    checkLimit();
  }

  // 发送动作已发生时不根据输入框清空推断成功，默认不重发。
  async function guardedContact(entry, action, image = false, delay = true) {
    if (typeof document === 'undefined') return action();
    showProcessing(entry);
    const gate = { entry, image, blocked:false, attempted:false, resolve:null };
    limitGate = gate;
    const docs = collectDocs();
    // 补查仅靠 CSS 动画显现的通知，不触发网络请求或试发。
    const poll = setInterval(() => {
      if (gate.blocked || state.stop) return;
      for (const doc of docs) {
        const notices = doc.querySelectorAll('[role="alert"],[role="dialog"],[aria-live],.toast,.alert,.modal');
        if (Array.from(notices).some(hasLimitNotice)) { latchLimit(); break; }
      }
    }, 300);
    const observer = new MutationObserver(changes => {
      for (const change of changes) {
        if (gate.blocked) break;
        const nodes = change.type === 'childList' ? [...change.addedNodes] : [change.target];
        // 提示可能拆成多段，后插入的片段本身不含“短”字。
        if (change.type === 'childList' && change.target.childNodes.length <= 12 &&
            change.target !== document.body && change.target !== document.documentElement) nodes.push(change.target);
        for (const node of nodes) {
          if (hasLimitNotice(node)) { latchLimit(); break; }
        }
      }
    });
    try {
      for (const doc of docs) {
        observer.observe(doc.documentElement, {subtree:true,childList:true,characterData:true,
          attributes:true,attributeFilter:['class','style','hidden','aria-hidden']});
        if (doc.body && hasLimitNotice(doc.body)) latchLimit();
      }
      while (!state.stop) {
        let result;
        if (!gate.blocked) {
          try {
            result = await action();
            if (!gate.blocked && !state.stop && delay) {
              if (state.results.length + 1 < batchTotal) await waitBetween();
              else if (gate.attempted) await sleep(500); // 最后一位仍留时间接收延迟出现的限制提示
            }
          } catch (err) {
            result = { ...entry, status:'失败', reason:err.message, ok:false, steps:[] };
          }
        }
        if (!gate.blocked) {
          if (gate.sentAt && (result.status === '成功' || result.sent === true)) result.sentAt = gate.sentAt;
          return result;
        }
        const decision = state.stop ? 'stop' : await new Promise(resolve => {
          gate.resolve = resolve;
          render();
        });
        gate.resolve = null;
        if (gate.attempted && decision !== 'retry') {
          return { ...entry, status:'待核对', ok:false, steps:[], at:new Date().toLocaleString(),
            reason:'检测到消息限制，发送结果不确定，未自动重发' };
        }
        if (decision === 'stop') break;
        gate.attempted = false;
        gate.sentAt = null;
        gate.blocked = false;
        state.paused = false;
        render();
      }
      return { ...entry, status:'未发送', ok:false, steps:[], reason:'已停止' };
    } finally {
      clearInterval(poll);
      observer.disconnect();
      limitGate = null;
      if (gate.blocked) state.paused = false;
    }
  }


  function collectDocs() {
    const docs = [document];
    const walk = (d) => {
      let frames = [];
      try { frames = Array.from(d.querySelectorAll('iframe, frame')); } catch (e) {}
      for (const f of frames) {
        try {
          const cd = f.contentDocument;
          if (cd && docs.indexOf(cd) < 0) { docs.push(cd); walk(cd); }
        } catch (e) { /* cross-origin */ }
      }
    };
    walk(document);
    return docs;
  }

  function isComposerCandidate(el) {
    if (!el) return false;
    const ph = (el.getAttribute && (el.getAttribute('placeholder') || el.getAttribute('data-placeholder'))) || '';
    if (/傳送|传送|发送/.test(ph) || ph.indexOf('Enter') >= 0) return true;
    const al = (el.getAttribute && el.getAttribute('aria-label')) || '';
    if (/訊息|消息|讯息/.test(al) || al.indexOf('メッセージ') >= 0) return true;
    return false;
  }

  // 先找 placeholder 命中者；找不到就退回右下角最大塊的可編輯元素
  function findComposer() {
    const docs = collectDocs();
    const sels = [
      'textarea-ex', '[placeholder*="傳送"]', '[data-placeholder*="傳送"]',
      '[placeholder*="Enter"]', '[contenteditable]', 'textarea',
      '[role="textbox"]', '[data-placeholder]'
    ];
    let fallback = null;
    let bestArea = 0;
    for (const d of docs) {
      for (const sel of sels) {
        let list = [];
        try { list = Array.from(d.querySelectorAll(sel)); } catch (e) { continue; }
        for (const el of list) {
          if (isComposerCandidate(el)) return el;
          const r = el.getBoundingClientRect();
          const area = r.width * r.height;
          if (r.width > 150 && r.height > 18 && r.x > window.innerWidth * 0.45 && area > bestArea) {
            bestArea = area;
            fallback = el;
          }
        }
      }
    }
    return fallback;
  }

  // 真正的可寫入目標：自訂元素通常把 textarea 藏在 shadow root 裡
  function editorTarget(el) {
    if (!el) return null;
    if (el.shadowRoot) {
      const inner = el.shadowRoot.querySelector('textarea, [contenteditable]');
      if (inner) return inner;
    }
    if (el.tagName === 'TEXTAREA-EX') {
      const inner = el.querySelector('textarea, [contenteditable]');
      if (inner) return inner;
    }
    return el;
  }

  function describeEditors() {
    const docs = collectDocs();
    const out = [];
    for (let i = 0; i < docs.length; i++) {
      let list = [];
      try {
        list = Array.from(docs[i].querySelectorAll(
          '[contenteditable], textarea, textarea-ex, [role="textbox"], [data-placeholder], [placeholder], input'
        ));
      } catch (e) {}
      for (const el of list) {
        const r = el.getBoundingClientRect();
        let inner = '';
        if (el.shadowRoot) {
          const t = el.shadowRoot.querySelector('textarea, [contenteditable]');
          if (t) inner = t.tagName + '(shadow)';
        }
        out.push({
          doc: i,
          tag: el.tagName,
          inner: inner,
          ce: el.getAttribute ? String(el.getAttribute('contenteditable')) : '',
          ph: (el.getAttribute && (el.getAttribute('placeholder') || el.getAttribute('data-placeholder'))) || '',
          cls: (el.className || '').toString().slice(0, 40),
          x: Math.round(r.x), y: Math.round(r.y),
          w: Math.round(r.width), h: Math.round(r.height)
        });
      }
    }
    return { docs: docs.length, vw: window.innerWidth, vh: window.innerHeight, editors: out };
  }

  const composerText = (el) => {
    if (!el) return '';
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return el.value || '';
    return el.innerText !== undefined ? el.innerText : (el.textContent || '');
  };

  // 以原生 setter 寫入並派發 input 事件（讓框架的狀態同步）
  function setNativeValue(el, text) {
    let proto = null;
    if (el.tagName === 'TEXTAREA') proto = window.HTMLTextAreaElement && window.HTMLTextAreaElement.prototype;
    else if (el.tagName === 'INPUT') proto = window.HTMLInputElement && window.HTMLInputElement.prototype;
    if (proto) {
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) {
        desc.set.call(el, text);
        return true;
      }
    }
    el.value = text;
    return true;
  }

  function dispatchInput(el, text) {
    try { el.dispatchEvent(new Event('input', { bubbles: true, composed: true })); } catch (e) {}
    try { el.dispatchEvent(new Event('change', { bubbles: true, composed: true })); } catch (e) {}
  }

  function dispatchPaste(el, text) {
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
      return true;
    } catch (e) {
      return false;
    }
  }

  async function insertText(el, text) {
    el.focus();
    await actionSleep(60);

    const isField = el.tagName === 'TEXTAREA' || el.tagName === 'INPUT';

    if (isField) {
      // 原生表單欄位：先用原生 setter + input 事件
      setNativeValue(el, text);
      dispatchInput(el, text);
      await actionSleep(150);
      if (normalize(composerText(el)).length > 0) return;
      // 備援：全選后以 insertText 取代
      try { el.select(); document.execCommand('insertText', false, text); } catch (e) {}
      await actionSleep(150);
      if (normalize(composerText(el)).length > 0) return;
      // 最后備援：paste 事件
      dispatchPaste(el, text);
      await actionSleep(180);
      return;
    }

    // contenteditable 路徑
    try {
      const sel = window.getSelection();
      sel.removeAllRanges();
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.addRange(range);
      document.execCommand('delete', false, null);
    } catch (e) {}
    await actionSleep(40);
    try {
      document.execCommand('insertText', false, text);
    } catch (e) {}
    await actionSleep(140);
    if (!normalize(composerText(el)).includes(normalize(text).slice(0, 40))) {
      dispatchPaste(el, text);
      await actionSleep(180);
    }
  }

  /* ------------------------------ 主流程 ------------------------------ */

  async function openChat(entry) {
    if (accountScope() !== account) throw new Error('账号已变动');
    // 清單是虛擬化的：先找到目標列（不存在就先捲動讓它掛載），再點它的「聊天」
    if (state.rows.some(r => r.name === entry.name && r.ambiguous) ||
        state.rows.filter(r => r.name === entry.name).length > 1) throw new Error('同名联系人，已跳过');
    let target = null;
    for (let attempt = 0; attempt < 3 && !target; attempt++) {
      const rows = scanRows();
      const hits = rows.filter(r => r.name === entry.name);
      if (hits.length > 1 || (hits.length && isRestricted(hits[0]))) throw new Error('同名或受限联系人');
      target = hits[0];
      if (!target) {
        // 目標不在目前渲染範圍：反复往清單底部捲，直到它出現
        const c = findScrollContainer();
        if (!c) break;
        c.scrollTop = Math.min(c.scrollHeight, c.scrollTop + Math.max(400, c.clientHeight * 0.9));
        c.dispatchEvent(new Event('scroll', { bubbles: true }));
        await actionSleep(500);
      }
    }
    if (!target) throw new Error('在清单中找不到「' + entry.name + '」（可能未载入或名称变动）');

    target.button.scrollIntoView({ block: 'center' });
    await actionSleep(120);

    // scrollIntoView 可能讓該列重新掛載，重新取一次按鈕
    let btn = target.button;
    if (!document.contains(btn)) {
      const again = scanRows().find((r) => r.name === entry.name);
      if (again) btn = again.button;
    }
    btn.click();
    checkLimit();
    // 用就绪检查代替固定等待。连续两次确认目标和输入框，换人时才使用发送间隔。
    const t0 = Date.now();
    let seen = '';
    let ready = false;
    while (Date.now() - t0 < 11000) {
      const cur = currentOpenName();
      if (cur) seen = cur;
      if (accountScope() !== account) throw new Error('账号已变动');
      const matched = cur === entry.name && !!findComposer();
      if (ready && matched) return;
      ready = matched;
      await actionSleep(150);
    }
    throw new Error('无法确认已开启「' + entry.name + '」' + (seen ? '（目前为「' + seen + '」）' : '（未侦测到开启中的聊天）'));
  }

  // 目前 UI 上被標記為開啟中的那一列名稱（LINE 會在該列加上 contact-chat-selected）
  function currentOpenName() {
    const sel = document.querySelector('[class*="contact-chat-selected"]');
    if (!sel) return '';
    const t = textOf(sel);
    // 該列的 innerText 會串上其他欄位，取最長的已知列名作為前綴比對依據
    const hit = state.rows.filter(r => r.name && t.startsWith(r.name))
      .sort((a, b) => b.name.length - a.name.length)[0];
    return hit ? hit.name : t.split('\n')[0].trim();
  }

  async function waitComposer(timeoutMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeoutMs || 6000)) {
      const h = findComposer();
      if (h) return h;
      await actionSleep(200);
    }
    return null;
  }

  // 找出「傳送」按鈕：必須是帶文字「傳送」的小按鈕（排除「升級聊天管理功能」等長字串）
  function findSendButton() {
    const limitY = window.innerHeight * 0.5;   // 传送钮在画面下半部
    let best = null;
    for (const b of document.querySelectorAll('button, [role="button"], a')) {
      const t = textOf(b).replace(/[\s\u200b-\u200d\ufeff]/g, '');
      if (t !== '傳送' && t !== '发送' && t !== '送信') continue;
      const r = b.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (r.y < limitY) continue;
      if (r.x < window.innerWidth * 0.5) continue;   // 输入区在右半边
      if (!best || r.y > best.r.y) best = { el: b, r: r };   // 取最下方那个
    }
    return best ? best.el : null;
  }

  async function composerEmpty(composer) {
    return normalize(composerText(composer)).length === 0;
  }

  /* ---------------------- 发图（批次） ---------------------- */

  const IMG_KEY = 'lbp_image_v1';

  // 取得目前選定的圖片：{ file, url, name, size, type }
  function getImage() {
    if (state.image && state.image.file) return state.image;
    return null;
  }

  // 把 File 轉成 dataURL 以便跨頁面保存
  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => reject(new Error('读取文件失败'));
      fr.readAsDataURL(file);
    });
  }

  function dataUrlToFile(dataUrl, name, type) {
    const parts = String(dataUrl).split(',');
    const bin = atob(parts[1] || '');
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new File([arr], name || 'image.png', { type: type || 'image/png' });
  }

  // 若 file input 尚未存在（點過圖片鈕才建立），先點一下圖片鈕把它生出來
  function ensureImageFileInput() {
    const fi = findImageFileInput();
    if (fi) return fi;
    const btn = findImageButton();
    if (!btn) return null;
    try { btn.click(); } catch (e) { return null; }
    return null;   // 建立是同步的，呼叫端再查一次
  }

  // 找出輸入區附近「可能是圖片/附件」的按鈕。
  // 注意：不可往上找到整頁（實測輸入框抓不到時會往上爬到 body，抓到 168 個無關按鈕）。
  function findImageButton() {
    const composer = findComposer();
    const container = composer && composer.parentElement ? composer.parentElement.parentElement : null;
    if (!container) return null;
    const want = /image|photo|图片|图片|照片|写真|画像|attach|附件|ファイル|上传|上传/i;
    for (const b of container.querySelectorAll('button, a, [role="button"], input')) {
      const r = b.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const hay = ((b.className || '') + ' ' + (b.getAttribute('title') || '') + ' ' +
                   (b.getAttribute('aria-label') || '') + ' ' + (b.textContent || '')).toString();
      if (want.test(hay)) return b;
    }
    return null;
  }


  // 找出 LINE 聊天室負責上傳圖片的 file input
  function findImageFileInput() {
    let best = null;
    for (const el of document.querySelectorAll('input[type="file"]')) {
      const acc = String(el.getAttribute('accept') || '');
      const isImg = acc.indexOf('image') >= 0 || acc === '';
      if (!isImg) continue;
      // 優先取 accept 明確含 image 的
      if (acc.indexOf('image') >= 0) return el;
      if (!best) best = el;
    }
    return best;
  }

  // 把圖片設定到 file input（框架才會收到變更）
  function setInputFile(input, file) {
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // 送出：等傳送鈕可用后點它（圖片送出通常靠這顆）
  async function sendAttached(composer) {
    // 等輸入框清空（有些流程貼上即送出）
    for (let i = 0; i < 12; i++) {
      await sleep(400);
      if (composer && !composerText(composer).trim()) {
        // 可能已送出，但圖片預覽仍在，繼續等傳送鈕
      }
      const btn = findSendButton();
      if (btn) {
        const disabled = btn.disabled || btn.getAttribute('aria-disabled') === 'true';
        if (!disabled) {
          btn.click();
          await sleep(900);
          return { ok: true, how: 'sendButton' };
        }
      }
    }
    // 備援：Enter
    if (composer) {
      const opt = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
      composer.dispatchEvent(new KeyboardEvent('keydown', opt));
      composer.dispatchEvent(new KeyboardEvent('keyup', opt));
      await sleep(900);
      return { ok: true, how: 'enter' };
    }
    return { ok: false, how: 'none' };
  }

  /* 实测：LINE 选图后会跳「确定要传送文件至此聊天室吗」确认弹窗，
     按「传送」才会真的送出 —— 也就是图片无法只附加不送出。
     因此这里会自动处理该弹窗。 */

  // 找出確認彈窗裡的「傳送」按鈕
  function findConfirmSendButton() {
    let best = null;
    let bestZ = -1;
    for (const el of document.querySelectorAll('button, a, [role="button"]')) {
      const t = textOf(el).replace(/[\s\u200b-\u200d\ufeff]/g, '');
      if (t !== '發送' && t !== '发送' && t !== '傳送' && t !== '传送' && t !== '確定' && t !== '确定' && t !== 'OK') continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      // 取 z-index 最高者（彈窗通常在覆蓋層）
      let z = 0, n = el;
      for (let i = 0; i < 8 && n; i++, n = n.parentElement) {
        const zz = parseInt(getComputedStyle(n).zIndex, 10);
        if (!isNaN(zz) && zz > z) z = zz;
      }
      if (z > bestZ) { bestZ = z; best = el; }
    }
    return best;
  }

  // 設定檔案到 file input
  function applyImageToInput(image) {
    let input = findImageFileInput();
    if (!input) { ensureImageFileInput(); input = findImageFileInput(); }
    if (!input) return { ok: false, reason: '找不到上传用的 file input' };
    try {
      setInputFile(input, image.file);
    } catch (e) {
      return { ok: false, reason: '设置文件失败：' + e.message };
    }
    return { ok: true };
  }

  // 记录触发发送的本地时间，不把等待确认和换人间隔算进去。
  function markSendTime() {
    if (limitGate) limitGate.sentAt = new Date().toTimeString().slice(0, 8);
  }

  // 送出圖片：設定檔案 → 處理確認彈窗 → 等預覽出現
  async function sendImage(image) {
    const steps = [];
    checkLimit();
    if (limitGate) limitGate.attempted = true;
    markSendTime();
    const a = applyImageToInput(image);
    if (!a.ok) return { ok: false, steps, reason: a.reason };
    steps.push('已设置文件');

    // 等確認彈窗（或直接開始上傳）
    let confirmed = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 6000) {
      await actionSleep(300);
      const btn = findConfirmSendButton();
      if (btn) {
        steps.push('出现确认弹窗');
        markSendTime();
        try { btn.click(); } catch (e) {}
        confirmed = true;
        steps.push('已按「传送」');
        break;
      }
    }
    if (!confirmed) steps.push('未出现确认弹窗（直接上传）');

    // 等送出完成：輸入框清空 或 出現預覽后又消失 或 傳送鈕消失
    let sent = false;
    const t1 = Date.now();
    while (Date.now() - t1 < 25000) {
      await actionSleep(500);
      const stillConfirm = findConfirmSendButton();
      if (stillConfirm) {
        try { stillConfirm.click(); } catch (e) {}
        continue;
      }
      const composer = editorTarget(findComposer());
      const empty = composer ? !composerText(composer).trim() : true;
      const pending = document.querySelectorAll('img[src^="blob:"]').length > 0;
      if (empty && !pending) { sent = true; break; }
    }
    steps.push(sent ? '已送出' : '送出状态未知（请人工确认）');
    return { ok: true, sent: sent, steps: steps, reason: sent ? '' : '未能确认送出结果' };
  }

  // 向后相容：舊名稱
  async function attachImageToComposer(image) { return sendImage(image); }



  // 批次發圖
  async function runImageBatch(entries) {
    if (state.running) return;
    const image = getImage();
    if (!image) { log('⚠ 还没选图片，请先按「选择图片」'); return; }

    batchTotal = entries.length;
    state.running = true;
    state.paused = false;
    state.stop = false;
    state.results = [];
    render();
    log('开始批次发图：' + entries.length + ' 位（图片：' + image.name + '）');

    for (const entry of entries) {
      if (state.stop) break;
      while (state.paused && !state.stop) await sleep(300);
      if (state.stop) break;
      const rec = await guardedContact(entry, async () => {
        let rec;
        try {
          await openChat(entry);
          const holder = await waitComposer(7000);
          if (!holder) throw new Error('找不到输入框（聊天室未载入？）');
          if (accountScope() !== account || currentOpenName() !== entry.name) throw new Error('聊天室已变动');
          const r = await attachImageToComposer(state.image);
          rec = {
            idx: entry.idx, name: entry.name,
            status: r.ok ? (r.sent ? '成功' : '待核对') : '失败',
            reason: r.ok ? ((r.sent === false ? '已附加未送出（' : '已发图（') + r.steps.join(' → ') + '）') : r.reason
          };
        } catch (err) {
          rec = { idx: entry.idx, name: entry.name, status: '失败', reason: (err && err.message) || String(err) };
        }
        return rec;
      }, true);
      record(rec);

    }

    state.running = false;
    const ok = state.results.filter((r) => r.status === '成功').length;
    const failed = state.results.filter(r=>r.status === '失败').length;
    log('发图结束：成功 ' + ok + ' / 失败 ' + failed + ' / 待核对 ' + state.results.filter(r=>r.status === '待核对').length);
    beacon('imgdone', { total: entries.length, ok: ok, fail: failed });
    render();
  }

  // 送出訊息：實測發現「點傳送鈕」不被接受、Enter 鍵事件才有效，所以 Enter 為主、點鈕為備援
  async function sendMessage(composer) {
    checkLimit();
    if (limitGate) limitGate.attempted = true;
    const opts = {
      key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
      bubbles: true, cancelable: true, composed: true
    };
    markSendTime();
    try { composer.dispatchEvent(new KeyboardEvent('keydown', opts)); } catch (e) {}
    try { composer.dispatchEvent(new KeyboardEvent('keypress', opts)); } catch (e) {}
    try { composer.dispatchEvent(new KeyboardEvent('keyup', opts)); } catch (e) {}
    const t0 = Date.now();
    while (Date.now() - t0 < 3000) {
      await actionSleep(200);
      if (await composerEmpty(composer)) return { ok: true, how: 'enter' };
    }

    // 備援：點「傳送」按鈕
    checkLimit();
    const btn = findSendButton();
    if (btn) {
      markSendTime();
      try { btn.click(); } catch (e) {}
      const t1 = Date.now();
      while (Date.now() - t1 < 2500) {
        await actionSleep(200);
        if (await composerEmpty(composer)) return { ok: true, how: 'clickButton' };
      }
    }
    return { ok: false, how: btn ? 'enter+clickButton' : 'enter' };
  }

  async function processOne(entry) {
    const rec = { idx: entry.idx, name: entry.name, status: '待处理', reason: '' };
    try {
      await openChat(entry);
      const holder = await waitComposer(7000);
      if (!holder) throw new Error('找不到输入框（等 7 秒仍未出现）');
      const composer = editorTarget(holder);
      if (accountScope() !== account || currentOpenName() !== entry.name) throw new Error('聊天室已变动');
      checkLimit();
      await insertText(composer, state.text);
      await actionSleep(260);
      const got = normalize(composerText(composer));
      const want = normalize(state.text);
      if (!got.includes(want.slice(0, 30))) {
        rec.status = '失败';
        rec.reason = '粘贴未生效（读回输入框为空或不相符）';
        return rec;
      }

      // 只有確認粘貼成功才送出，避免送出空訊息或殘留內容
      if (state.autoSend) {
        if (accountScope() !== account || currentOpenName() !== entry.name) throw new Error('聊天室已变动');
        const s = await sendMessage(composer);
        if (s.ok) {
          rec.status = '成功';
          rec.reason = '已粘贴并送出（' + s.how + '）';
        } else {
          rec.status = '失败';
          rec.reason = '已粘贴但送出失败（输入框仍有内容，请手动确认）';
        }
        return rec;
      }

      rec.status = '仅填入';
      rec.reason = '已粘贴，未发送';
      return rec;
    } catch (err) {
      rec.status = '失败';
      rec.reason = (err && err.message) || String(err);
      return rec;
    }
  }

  async function runBatch(entries) {
    if (state.running) return;
    batchTotal = entries.length;
    state.running = true;
    state.paused = false;
    state.stop = false;
    state.results = [];
    render();
    log('开始处理文字：' + entries.length + ' 位' + (state.autoSend ? '（会自动送出）' : '（只填入，不送出）'));
    for (const entry of entries) {
      if (state.stop) break;
      while (state.paused && !state.stop) await sleep(300);
      if (state.stop) break;
      const rec = await guardedContact(entry, () => processOne(entry));
      record(rec);

    }
    state.running = false;
    const ok = state.results.filter((r) => r.status === '成功').length;
    const ng = state.results.filter((r) => r.status === '失败').length;
    log('结束：成功 ' + ok + ' / 失败 ' + ng + ' / 待核对 ' + state.results.filter(r=>r.status === '待核对').length);
    render();
    beacon('done');

  }

  /* ---------------------- 礼包码批次发送 ---------------------- */

  // 對單一對象發送他的禮包碼
  async function sendGiftTo(entry) {
    const rec = {
      idx: entry.idx, name: entry.name, code: entry.code,
      uid: '',
      status: '', reason: '', at: ''
    };
    try {
      if (!entry.code) throw new Error('这位没有配对到礼包码');
      await openChat(entry);                         // 内含「贴对人」防护，不符会丢错
      const holder = await waitComposer(7000);
      if (!holder) throw new Error('找不到输入框（聊天室未载入？）');
      const composer = editorTarget(holder);

      const msg = renderGiftMessage(lockedTemplate, entry.code);
      if (accountScope() !== account || currentOpenName() !== entry.name) throw new Error('聊天室已变动');
      checkLimit();
      await insertText(composer, msg);
      await actionSleep(260);

      const got = normalize(composerText(composer));
      // 驗證：輸入框內容必須含「這一位的」禮包碼
      if (got.indexOf(normalize(entry.code)) < 0) {
        throw new Error('输入框未出现该礼包码（读回不符）');
      }

      if (state.autoSend) {
        if (accountScope() !== account || currentOpenName() !== entry.name) throw new Error('聊天室已变动');
        rec.status = '待核对';
        const s = await sendMessage(composer);
        if (!s.ok) throw new Error('已填入但送出失败（输入框仍有内容）');
        rec.status = '成功';
        rec.reason = '已发送（' + s.how + '）';
      } else {
        rec.status = '仅填入';
        rec.reason = '已填入，未送出（自动发送已关闭）';
      }
      rec.at = new Date().toLocaleString();
      return rec;
    } catch (err) {
      if (rec.status !== '待核对') rec.status = '失败';
      rec.reason = (err && err.message) || String(err);
      rec.at = new Date().toLocaleString();
      return rec;
    }
  }

  // 試發與正式任務共用待處理佇列，不修改原始配對。
  async function runGiftBatch(queue) {
    if (state.running) return;
    if (!queue.length) return log('没有待处理对象');
    state.results = [];
    batchTotal = queue.length;
    state.running = true;
    state.paused = false;
    state.stop = false;
    render();
    log('开始处理礼包码' + '：' + queue.length + ' 位' +
        (state.autoSend ? '（会自动送出）' : '（只填入，不送出）'));

    for (let i = 0; i < queue.length; i++) {
      if (state.stop) break;
      while (state.paused && !state.stop) await sleep(300);
      if (state.stop) break;
      const p = queue[i];
      if (accountScope() !== account) { log('账号已变动，已中止'); break; }
      const at = state.giftLedger.findIndex(r => r.name === p.name && r.code === p.code);
      const index = at < 0 ? state.giftLedger.length : at;
      // 實發前先寫入待核對，意外關頁時不可自動重送。
      if (state.autoSend) {
        state.giftLedger[index] = { ...p, status: '待核对', reason: '发送中断，请手动核对' };
        if (!saveGiftState()) break;
      }
      const rec = await guardedContact(p, () => sendGiftTo(p));
      state.giftLedger[index] = rec;
      if (!saveGiftState()) state.stop = true;
      record(rec);

    }

    state.running = false;
    const ok = state.giftLedger.filter((r) => r.status === '成功').length;
    const ng = state.giftLedger.filter((r) => r.status === '失败').length;
    log('结束：账本累计 成功 ' + ok + ' / 失败 ' + ng + '（共 ' + state.giftLedger.length + ' 笔）');
    log('→ 可按「导出对照表 CSV」取得 礼包码 / LINE名称 / UID');
    render();
    beacon('giftdone', { total: state.giftLedger.length, ok: ok, fail: ng });

  }

  /* ------------------------------ 介面 ------------------------------ */

  let logEl, statsEl, tableEl, displayedResults, processingRow;
  let displayedCount = 0;

  function syncRecordTable() {
    if (displayedResults === state.results) return;
    displayedResults = state.results;
    displayedCount = 0;
    // 统计和导出只跟随本轮结果，表格保留本次打开面板以来的完整时间线。
    processingRow = null;
  }

  function fillRecordRow(tr, r) {
    const codeHead = tableEl.getRootNode().getElementById('codehead');
    if (r.code && codeHead.hidden) {
      codeHead.hidden = false;
      for (const cell of tableEl.querySelectorAll('.event')) cell.colSpan = 6;
    }
    tr.replaceChildren();
    for (const v of [r.idx, r.name, r.sentAt || '—', r.code || '—', r.status, r.reason]) {
      tr.insertCell().textContent = v ?? '';
    }
    tr.className = r.status === '处理中' ? 'processing' : '';
    if (r.status === '待核对' || r.status === '失败') tr.style.color = '#c1121f';
    logEl.scrollTop = logEl.scrollHeight;
  }

  function showProcessing(entry) {
    syncRecordTable();
    processingRow = tableEl.insertRow();
    const start = new Date().toTimeString().slice(0, 8);
    processingRow.title = start + ' 开始处理';
    fillRecordRow(processingRow, {idx:entry.idx, name:entry.name, code:entry.code,
      status:'处理中', reason:start + ' 开始'});
  }

  function log(msg, red = false) {
    const line = document.createElement('div');
    if (red) line.style.cssText = 'color:#c1121f;font-weight:700';
    const clock = document.createElement('time');
    clock.textContent = new Date().toTimeString().slice(0, 8);
    line.append(clock, msg);
    if (logEl) {
      if (!red && /✗|失败|请先|没有|已完成|结束|中止|请核对|同名/.test(msg) && !msg.includes('只有 '))
        logEl.getRootNode().getElementById('hint').textContent = msg.slice(0,100);
      syncRecordTable();
      const cell = tableEl.insertRow().insertCell();
      cell.colSpan = tableEl.getRootNode().getElementById('codehead').hidden ? 5 : 6;
      cell.className = red ? 'event alert' : 'event';
      cell.appendChild(line);
      logEl.scrollTop = logEl.scrollHeight;
    }
    console.log('[LINE 批量粘贴] ' + msg);
  }

  function render() {
    if (!statsEl) return;
    const s = state.results.filter((r) => r.status === '成功').length;
    const f = state.results.filter((r) => r.status === '失败').length;
    statsEl.textContent =
      '联系人 ' + state.rows.length + ' 位 ｜ 本轮已处理 ' + state.results.length +
      ' ｜ 成功 ' + s + ' ｜ 失败 ' + f + (limitGate?.blocked ? ' ｜ 消息限制，已暂停' : state.running ? ' ｜ 执行中' : '');
    const panelRoot = statsEl.getRootNode();
    if (!state.running) panelRoot.getElementById('pause').textContent = '暂停';
    for (const el of panelRoot.querySelectorAll('input,textarea,button,select')) {
      if (el.matches('textarea,input[type="text"]')) {
        el.readOnly = state.running || state.scanning;
      } else if (!el.matches('.copy') && !['pause','stop','hide'].includes(el.id)) {
        el.disabled = state.running || state.scanning;
      }
    }
    syncRecordTable();
    if (processingRow) processingRow.cells[4].textContent = limitGate?.blocked ? '已暂停' : '处理中';
    while (displayedCount < state.results.length) {
      const r = state.results[displayedCount++];
      fillRecordRow(processingRow || tableEl.insertRow(), r);
      processingRow = null;
    }
    onRender();
  }

  function buildPanel() {
    if (document.getElementById('lbp-host')) return;
    const host = document.createElement('div');
    host.id = 'lbp-host';
    host.style.cssText = 'position:fixed;z-index:2147483647;right:16px;top:16px;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        *{box-sizing:border-box} [hidden]{display:none!important}
        .panel{width:520px;max-width:calc(100vw - 24px);max-height:calc(100vh - 36px);background:#fff;color:#223932;border:1px solid #d3e1dc;border-radius:14px;box-shadow:0 8px 32px #102f2426;font:14px/1.55 "Microsoft YaHei UI","Microsoft YaHei",sans-serif;display:flex;flex-direction:column;overflow:hidden}
        .hd,.row,nav{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
        .hd{padding:10px 14px;background:#07864c;color:white;font-size:16px;font-weight:700;flex:none}
        .hd button{color:white;border:0;background:transparent;padding:2px 5px;font-size:18px}
        .drag{cursor:nwse-resize}.hd small{font-size:12px;font-weight:400}
        .bd{padding:12px;overflow:auto;min-height:0;display:flex;flex-direction:column;gap:12px;overscroll-behavior:contain}
        .bd>*{flex:none}section{padding:12px;background:var(--bg);border:1px solid var(--line);color:var(--ink);border-radius:10px}
        .yellow{--bg:#fffaeb;--line:#f0dfad;--ink:#86550a}
        .text{--bg:#eefaf3;--line:#bce7ce;--ink:#087348}
        .image{--bg:#eff6ff;--line:#c7defa;--ink:#165eb0}
        .gift{--bg:#f7f2ff;--line:#e5d5f7;--ink:#7036ac}
        .tag{--bg:#ebfaf9;--line:#b8e5df;--ink:#076d72}
        button,select,input,textarea{font:inherit;color:#233b36;background:white;padding:6px 9px;border-radius:7px;border:1px solid #ccdcd6;min-width:0;max-width:100%}
        button,select,summary{cursor:pointer}button{color:var(--ink,#29433c);border-color:var(--line,#ccdcd6);font-weight:600}
        button:hover,summary:hover{filter:brightness(.94);text-decoration:underline}button:disabled,select:disabled{opacity:.53;cursor:default}
        nav button{flex:1;background:var(--bg);white-space:nowrap;padding:8px 4px}
        button.p,button[aria-selected=true]{background:var(--ink);color:white;border-color:var(--ink)}
        .d,.warn{color:#ac3615}label{display:flex;align-items:center;gap:5px;white-space:nowrap}input[type=checkbox]{accent-color:#07864c}
        input[type=number]{width:70px;padding:4px}input[type=text]{width:100%}.fill{flex:1;min-width:108px}
        textarea{display:block;min-height:44px;overflow:auto;resize:vertical;width:100%;height:76px;margin-top:7px;flex-shrink:0}
        textarea,input[type=text],.tbl,#pairs{-webkit-user-select:text;user-select:text}
        .copy{font-size:13px;padding:4px 9px}
        #txt{height:125px}#giftcodes{height:92px}
        .grip{height:10px;cursor:ns-resize;background:repeating-linear-gradient(90deg,#b7cbc4 0 5px,transparent 5px 10px);background-clip:content-box;padding:2px 0;margin:4px 0}
        .grip:hover{background:var(--ink,#087348)}details[open]>summary,.gap{margin-bottom:8px}summary{font-weight:600}
        .tbl{font-size:11px;overflow:auto;overflow-wrap:anywhere;height:240px;min-height:50px}
        .tbl table{border-spacing:0;table-layout:fixed;font:12px/1.55 "Microsoft YaHei UI","Microsoft YaHei",sans-serif}
        .tbl th,.tbl td{padding:3px 4px;border-bottom:1px solid #eee;vertical-align:top}
        .tbl th{position:sticky;top:0;background:#f4f8f6}
        .tbl th:first-child{width:34px}.tbl th:nth-child(3){width:68px}.tbl th:nth-child(5){width:52px}
        .tbl td:nth-child(3){font-variant-numeric:tabular-nums;white-space:nowrap}
        .tbl table:has(#codehead[hidden]) td:nth-child(4){display:none}
        .tbl .event{color:#39594f;font-size:12px;background:#f8fbfa}
        .tbl .event div{display:flex;gap:10px}
        .tbl time{flex:none;font-variant-numeric:tabular-nums;opacity:.85}
        .tbl .alert{background:#fff0f0}
        .tbl .processing{color:#075e43;background:#e8f8f0}
        table{width:100%;text-align:left}.stats,.meta,small{font-size:13px}.meta{color:#47645c}
        .note{flex:none;max-height:85%;overflow:auto;border-top:1px solid #dae6df;padding:12px 14px;background:#f7faf9}.note .p{flex:1;padding:9px}
        #meter{font-size:13px;font-variant-numeric:tabular-nums;margin-bottom:6px}
        #meter b{color:#087348;font-size:14px}
        #meter.slow b,#meter.slow #visibility{color:#a24109}
        #meter .row{gap:2px 12px}
        #meter #visibility{font-weight:600}
        #numbers{font-weight:700;color:#243831}#imgprev{max-width:100%;max-height:120px}
        #hint{font-size:13px;overflow-wrap:anywhere;max-height:60px;overflow:auto}
        progress{width:100%;accent-color:#07864c}#options{color:#415851;background:#f5f8f7;padding:8px;border-radius:8px}
        #pairs{white-space:pre-wrap;max-height:135px;overflow:auto;overflow-wrap:anywhere}
        .panel:has(.bd[style*="display: none"]){height:auto!important}
      </style>
      <div class="panel" lang="zh-CN">
        <div class="hd"><span>LINE 批量助手<small></small></span><span><span id="drag" class="drag" title="调整面板大小">◢</span> <button id="hide" title="收起">−</button><button id="kill" title="关闭">×</button></span></div>
        <div class="bd">
          <section class="yellow">
            <div class="row gap"><b>联系人与筛选</b><button id="scanall">开始扫描</button></div>
            <details open id="filters"><summary id="filterlabel">筛选条件</summary>
              <div class="row gap"><label class="fill">只发给<input id="finc" type="text" placeholder="VIP, 活动"></label>
              <label class="fill">排除<input id="fexc" type="text" placeholder="测试"></label></div>
              <label class="gap"><input id="friendonly" type="checkbox">仅好友且有标签</label>
              <details class="gap"><summary id="rangelabel">指定名单与范围</summary>
                <small>先按扫描顺序选取联系人，再套用筛选条件。</small>
                <div class="row"><label>从第<input id="from" type="number" min="1" value="1">位</label><label>到第<input id="to" type="number" min="0" placeholder="最后">位</label><small>留空或填 0 表示最后一位</small></div>
                <div class="row"><b>指定名单</b><button id="copynames" class="copy">复制</button></div>
                <textarea id="fnames" placeholder="每行一个 LINE 名称，留空不限"></textarea>
              </details>
            </details>
            <div class="row"><span id="numbers"></span><button id="fpreview">查看原因</button></div>
            <small id="reasons" style="white-space:pre-line;overflow-wrap:anywhere" hidden></small>
          </section>
          <nav aria-label="任务">
            <button id="texttab" class="text">文字</button><button id="imagetab" class="image">图片</button>
            <button id="gifttab" class="gift">礼包码</button><button id="tagtab" class="tag">加标签</button>
          </nav>
          <section id="textpage" class="text">
            <div class="row"><b>消息内容</b><div class="row"><button id="copytext" class="copy">复制</button><button id="cleartext">清空</button></div></div>
            <textarea id="txt" spellcheck="false" placeholder="输入要发送的文字"></textarea>
          </section>
          <section id="imagepage" class="image">
            <div class="row gap"><button id="imgpick">选择图片</button><span class="fill" id="imginfo">尚未选择图片</span><button id="imgclear">移除</button></div>
            <input type="file" id="imgfile" accept="image/*" hidden><img id="imgprev" alt="" style="display:none">
            <p class="warn">图片会直接发出，无法仅填入。</p>
            <button id="imgtest">向当前聊天室实发 1 张</button>
          </section>
          <section id="giftpage" class="gift">
            <div class="row"><b>消息模板</b><div class="row"><button id="copytpl" class="copy">复制</button><button id="insertcode">＋ 插入 {CODE}</button></div></div>
            <textarea id="gifttpl" placeholder="你好，你的礼包码是 {CODE}。留空只发码"></textarea>
            <div class="row"><b>礼包码</b><small id="giftinfo"></small><button id="copycodes" class="copy">复制</button></div>
            <textarea id="giftcodes" placeholder="每行一个，按名单顺序配对"></textarea>
            <div class="row"><button id="giftpreview">预览配对</button><small id="paircount"></small></div>
            <details><summary>配对与账本</summary><div id="pairs"></div><button id="giftclearbook" class="d">清空当前游戏账本</button>
              <div id="archive" hidden><small id="archiveinfo"></small> <button id="exportarchive">导出旧版归档 CSV</button></div>
            </details>
          </section>
          <section id="tagpage" class="tag">
            <div class="row gap"><b>名单来源</b><select id="source"><option value="filter">使用筛选结果</option><option value="manual">手动粘贴</option></select></div>
            <div id="manual"><div class="row"><b>联系人名单</b><button id="copytags" class="copy">复制</button></div><textarea id="taglist" placeholder="每行一个联系人名称，必填"></textarea></div>
            <label class="gap">标签名称<input id="tagname" type="text" placeholder="多个用逗号分隔"></label>
            <div class="row"><small id="tagstats"></small><button id="tagpreview">预览标签</button></div>
          </section>
          <div class="row meta">
            <label id="delay">间隔<input id="interval" type="number" min="0" step="0.5" value="4">秒</label>
            <div class="row"><select id="exports" aria-label="导出内容"><option value="">选择导出内容</option><option value="all">全部已扫描联系人</option><option value="filtered">筛选结果</option><option value="results">执行结果</option><option value="codes">礼包码账本</option></select>
            <button id="downloadcsv" class="text p">导出 CSV</button></div>
            <button id="expcontacts" hidden>导出联系人</button><button id="export" hidden>导出结果</button><button id="giftreport" hidden>导出账本</button>
          </div>
          <details id="records"><summary>执行记录</summary><div id="lastbatch"></div><div id="stats" class="stats"></div>
            <div id="log" class="tbl"><table><thead><tr><th>#</th><th>联系人</th><th title="工具触发发送的本地时间，非送达时间">发送时间</th><th id="codehead" hidden>礼包码</th><th>状态</th><th>原因</th></tr></thead><tbody id="body"></tbody></table></div>
          </details>
          <details id="options"><summary>设置与诊断</summary><div class="row"><label>扫描轮数<input id="passes" type="number" min="1" max="60" value="2"></label><button id="scan">仅扫当前</button><button id="dbg">检查输入框</button><button id="imgprobe">发图探测</button></div></details>
        </div>
        <div class="note text">
          <div id="limitnotice" role="alert" hidden style="color:#bf1422;font-weight:700">
            <div id="limitmessage"></div>
            <label id="retrybox" hidden><input type="checkbox" id="retrylimit">已确认这位未收到，重试这一位</label>
          </div>
          <div id="hint" role="status"></div>
          <div id="livebatch"><div id="meter" hidden>
            <div class="row"><b id="runlabel"></b><span id="completed"></span></div>
            <div class="row"><span id="mean"></span><span id="eta"></span></div>
            <div class="row"><span id="visibility"></span><span id="lasttime"></span></div>
          </div></div>
          <div class="row gap"><span id="summary"></span><label id="mode"><input type="checkbox" id="autosend">自动发送</label></div>
          <progress id="progress" hidden></progress>
          <div class="row"><button id="trial">实发测试 3 人</button><button id="start" class="p">核对文字</button>
            <button id="imgsend" class="p">核对图片</button><button id="gifttest">实发测试 3 人</button>
            <button id="giftrun" class="p">核对配对</button><button id="giftresume" class="p">继续发送</button>
            <button id="tagrun" class="p">核对标签</button><button id="limitresume" class="p" hidden>核对填入</button><button id="pause">暂停</button><button id="stop" class="d">停止</button>
          </div>
        </div>
      </div>`;
    document.documentElement.appendChild(host);

    const $ = (id) => root.getElementById(id);
    // 只隔离面板内的编辑操作，保留浏览器原生选择、粘贴和右键菜单。
    const editable = 'textarea,input[type="text"]';
    const selectedText = field => field.value.slice(field.selectionStart, field.selectionEnd);
    for (const type of ['selectstart','contextmenu','keydown','keyup']) {
      root.addEventListener(type, e => {
        if (!e.target.matches(editable + ',.tbl,.tbl *,#pairs')) return;
        if (type.startsWith('key') && !((e.ctrlKey || e.metaKey) && /^(a|c|Insert)$/i.test(e.key))) return;
        e.stopPropagation();
      });
    }
    root.addEventListener('copy', e => {
      e.stopPropagation();
      if (!e.target.matches(editable) || !e.clipboardData) return;
      const text = selectedText(e.target);
      if (!text) return;
      e.clipboardData.setData('text/plain', text);
      e.preventDefault();
    });

    async function copyField(button, field) {
      const text = selectedText(field) || field.value;
      let label = '内容为空';
      if (text) {
        try {
          await navigator.clipboard.writeText(text);
          label = '已复制';
        } catch {
          const start = field.selectionStart, end = field.selectionEnd;
          field.focus({preventScroll:true});
          if (start === end) field.select();
          let ok = false;
          try { ok = document.execCommand('copy'); } catch {}
          if (ok) field.setSelectionRange(start,end);
          label = ok ? '已复制' : '请按 Ctrl+C';
        }
      }
      button.textContent = label;
      clearTimeout(button.resetLabel);
      button.resetLabel = setTimeout(() => { button.textContent = '复制'; }, 1800);
    }
    for (const button of root.querySelectorAll('.copy')) button.title = '复制选中的文字，未选中时复制全部';
    if ($('copytext')) $('copytext').addEventListener('click', e=>copyField(e.currentTarget,$('txt')));
    if ($('copytpl')) $('copytpl').addEventListener('click', e=>copyField(e.currentTarget,$('gifttpl')));
    if ($('copycodes')) $('copycodes').addEventListener('click', e=>copyField(e.currentTarget,$('giftcodes')));
    if ($('copynames')) $('copynames').addEventListener('click', e=>copyField(e.currentTarget,$('fnames')));
    if ($('copytags')) $('copytags').addEventListener('click', e=>copyField(e.currentTarget,$('taglist')));
    function rangeRows() {
      const from = parseInt($('from').value, 10) || 1;
      const to = parseInt($('to').value, 10);
      return state.rows.filter(r => r.idx >= from && (!(to > 0) || r.idx <= to));
    }
    root.addEventListener('click', e => {
      if (e.target.closest('button') && !['hide','stop','kill'].includes(e.target.id) && accountScope() !== account) {
        e.stopImmediatePropagation();
        return log('账号或页面已变动，请重新整理');
      }
      if (state.scanning && e.target.closest('button') && e.target.id !== 'hide' && !e.target.matches('.copy')) {
        e.stopImmediatePropagation();
        log('请等待扫描完成');
      }
    }, true);
    logEl = $('log');
    statsEl = $('stats');
    tableEl = $('body');
    const recordsPanel = $('records');
    if (recordsPanel) recordsPanel.addEventListener('toggle', () => {
      if (recordsPanel.open) logEl.scrollTop = logEl.scrollHeight;
    });
    $('txt').value = state.text;
    const cb = $('autosend');
    if (cb) cb.checked = !!state.autoSend;
    if ($('finc')) $('finc').value = state.filterInclude || '';
    if ($('fexc')) $('fexc').value = state.filterExclude || '';
    if ($('fnames')) $('fnames').value = state.filterNames || '';
    if ($('fnames')) $('fnames').addEventListener('input', (e) => {
      state.filterNames = e.target.value;
      saveSetting('lbp_filter_names', state.filterNames);
    });
    if ($('finc')) $('finc').addEventListener('input', (e) => {
      state.filterInclude = e.target.value;
      saveSetting('lbp_filter_inc', state.filterInclude);
    });
    const fo = $('friendonly');
    if (fo) {
      fo.checked = !!state.friendOnly;
      fo.addEventListener('change', (e) => {
        state.friendOnly = !!e.target.checked;
        saveSetting('lbp_friendonly', state.friendOnly ? '1' : '0');
        log(state.friendOnly ? '已开启：只发好友＋有标签' : '已关闭：不限制类型');
      });
    }
    if ($('fexc')) $('fexc').addEventListener('input', (e) => {
      state.filterExclude = e.target.value;
      saveSetting('lbp_filter_exc', state.filterExclude);
    });
    let showReasons = false;
    if ($('fpreview')) $('fpreview').addEventListener('click', () => {
      showReasons = !showReasons;
      refresh();
    });

    // 為某個框加上下方拖曳把手（自製，不受 max-height 限制）
    function attachGrip(el, key, minH, maxH, defaultH = 60) {
      if (!el || !el.parentNode) return null;
      const saved = parseInt(loadSaved(key), 10);
      el.style.height = Math.min(maxH, Math.max(minH, saved > 0 ? saved : el.getBoundingClientRect().height || defaultH)) + 'px';
      el.style.overflow = 'auto';

      const grip = document.createElement('div');
      grip.className = 'grip';
      grip.title = '拖我调整这个框的高度';
      el.parentNode.insertBefore(grip, el.nextSibling);

      grip.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const h0 = el.getBoundingClientRect().height;
        const y0 = e.clientY;
        const move = (ev) => {
          const h = Math.max(minH, Math.min(maxH, h0 + (ev.clientY - y0)));
          el.style.height = h + 'px';
        };
        const up = () => {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          saveSetting(key, String(Math.round(el.getBoundingClientRect().height)));
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      });
      return grip;
    }

    // 面板右下角把手：拖曳調整整個面板大小
    (function () {
      const panel = root.querySelector('.panel');
      const grip = $('drag');
      if (!panel || !grip) return;
      const sw = parseInt(loadSaved('lbp_panel_w'), 10);
      const sh = parseInt(loadSaved('lbp_panel_h'), 10);
      if (sw > 300) panel.style.width = sw + 'px';
      if (sh > 300) panel.style.height = sh + 'px';
      grip.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const r0 = panel.getBoundingClientRect();
        const sx = e.clientX, sy = e.clientY;
        const move = (ev) => {
          const w = Math.max(340, Math.min(window.innerWidth - 40, r0.width + (ev.clientX - sx)));
          const h = Math.max(260, Math.min(window.innerHeight - 40, r0.height + (ev.clientY - sy)));
          panel.style.width = w + 'px';
          panel.style.height = h + 'px';
        };
        const up = () => {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          saveSetting('lbp_panel_w', String(Math.round(panel.getBoundingClientRect().width)));
          saveSetting('lbp_panel_h', String(Math.round(panel.getBoundingClientRect().height)));
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      });
    })();

    if ($('hide')) $('hide').addEventListener('click', () => {
      const bd = root.querySelector('.bd');
      const note = root.querySelector('.note');
      const hide = bd.style.display !== 'none';
      bd.style.display = hide ? 'none' : 'flex';
      note.style.display = hide ? 'none' : 'block';
      $('hide').textContent = hide ? '+' : '—';
    });
    if ($('kill')) $('kill').addEventListener('click', () => {
      clearInterval(meterTimer);
      document.removeEventListener('visibilitychange', visibilityChange);
      try { window[KEY] = false; } catch (e) {}
      host.remove();
      console.log('[LINE 批量粘贴] 面板已关闭；再点一次书签小工具即可重新开启。');
    });
    if ($('txt')) $('txt').addEventListener('input', (e) => {
      state.text = e.target.value;
      saveText(state.text);        // 记住你粘贴的内容，下次开启自动带回
    });
    if ($('autosend')) $('autosend').addEventListener('change', (e) => {
      state.autoSend = !!e.target.checked;
      log(state.autoSend ? '已开启：自动发送' : '已关闭：仅填入');
    });
    if ($('interval')) $('interval').value = String(state.intervalSec);
    if ($('interval')) $('interval').addEventListener('input', (e) => {
      const v = parseFloat(e.target.value);
      if (!isNaN(v) && v >= 0) {
        state.intervalSec = v;
        saveSetting('lbp_interval_sec', String(v));
      }
    });
    if ($('scan')) $('scan').addEventListener('click', () => {
      state.rows = scanRows();
      state.results = [];
      log('扫描到 ' + state.rows.length + ' 位联系人（依目前排序）');
      log('前 5 位：' + state.rows.slice(0, 5).map((r) => r.name).join(' / '));
      log('后 3 位：' + state.rows.slice(-3).map((r) => r.name).join(' / '));
      log('⚠ 清单是边滚动边载入的：请把左侧清单卷到最底部，再按一次「扫描联系人」，' +
          '确认最后一位就是你看到的最后一位，否则会漏掉后面的联系人。');
      render();
      beacon('scan', { names: state.rows.map((r) => r.name) });
    });
    let scanned = false;
    if ($('scanall')) $('scanall').addEventListener('click', async () => {
      if (state.running) return log('批次进行中，请先停止');
      const passes = Math.max(1, parseInt($('passes').value, 10) || 2);
      log('反复扫描载入清单中…（总共 ' + passes + ' 轮，请不要动鼠标）');
      const before = uniqueNames();
      if (state.scanning) return;
      state.scanning = true;
      render();
      let r;
      try {
        if (demo) {
          await sleep(250);
          const collected = Array.from({length:126}, (_,i) => ({
            idx:i+1, name:'示例'+(i+1), tags:i<18?'VIP':'', type:'好友'
          }));
          r = {collected, passes:1, names:collected.length, trace:[]};
        } else r = await scanUntilStable({ maxPasses: passes });
      }
      catch (err) { return log('扫描失败：' + err.message); }
      finally { state.scanning = false; render(); }
      scanned = true;
      state.rows = r.collected;
      state.results = [];
      log('共 ' + r.passes + ' 轮：可见 ' + before + ' → 收集到 ' + r.names + ' 位');
      log('前 3 位：' + state.rows.slice(0, 3).map((x) => x.name).join(' / '));
      log('后 3 位：' + state.rows.slice(-3).map((x) => x.name).join(' / '));
      render();
      beacon('scrollloaded', {
        before: before,
        after: r.names,
        rounds: r.passes,
        reachedBottom: true,
        everScrolled: true,
        trace: r.trace,
        names: state.rows.map((x) => x.name)
      });
    });

    if ($('start')) $('start').addEventListener('click', async () => {
      if (state.running) return log('批次进行中，请先停止');
      const from = parseInt($('from').value, 10) || 1;

      // 直接沿用現有清單（按過「掃描全部」就用它的完整名單），不再自動載入，
      // 避免在你已經載好之后又白等好幾輪。
      if (!state.rows.length) {
        state.rows = scanRows();
        log('（尚未扫描过，先抓目前画面上的 ' + state.rows.length + ' 位）');
      } else {
        log('沿用现有清单：' + state.rows.length + ' 位');
        if (state.rows.length <= 25) {
          log('⚠ 这份清单只有 ' + state.rows.length + ' 位；若其实更长，' +
              '请先扫描联系人再开始，否则会漏掉后面的联系人。');
        }
      }
      if (!state.rows.length) return log('没有扫到联系人，请确认在联系人页面');
      // 同名聯絡人會讓「是否貼對人」的判斷失效，先提醒使用者
      const seen = {};
      const dups = [];
      for (const r of state.rows) {
        if (seen[r.name]) { if (dups.indexOf(r.name) < 0) dups.push(r.name); }
        seen[r.name] = true;
      }
      if (dups.length) {
        log('⚠ 有 ' + dups.length + ' 组同名联系人，无法保证贴对人，建议先取消勾选或自行处理：');
        log('   ' + dups.slice(0, 5).join(' / '));
      }
      let to = parseInt($('to').value, 10) || state.rows.length;
      if (to <= 0 || to > state.rows.length) to = state.rows.length;
      const inRange = rangeRows();
      const kept = applyFilter(inRange);                       // 套用筛选
      const entries = kept.map((r) => ({ idx: r.idx, name: r.name, tags: r.tags }));
      if (inRange.length !== entries.length) {
        log('筛选：' + inRange.length + ' 位 → 实际发送 ' + entries.length +
            ' 位（排除 ' + (inRange.length - entries.length) + ' 位）');
      }
      if (!entries.length) return log('⚠ 筛选后没有任何人符合，已中止（请调整筛选条件）');
      log('批次 ' + from + '–' + to + '，共 ' + entries.length + ' 位');
      if (!state.text.trim()) return log('请先填写消息');
      const queue = entries.filter(e=>!state.autoSend || !tested.has(e.name));
      if (!queue.length || !confirm(account + (state.autoSend ? ' · 确认实发，无法撤回' : ' · 仅填入') +
          ' · ' + queue.length + ' 人\n' + queue.slice(0,3).map(r=>r.name).join('、') + (queue.length>3?'…':'') + '\n' + state.text)) return;
      runBatch(queue);
    });
    if ($('limitresume')) $('limitresume').addEventListener('click', () => {
      const gate = limitGate;
      if (!gate?.blocked || !gate.resolve || state.stop) return;
      if (collectDocs().some(d=>d.body && hasLimitNotice(d.body))) {
        log('检测到消息限制，LINE 仍显示提示，已保持暂停。', true);
        $('limitmessage').textContent = 'LINE 仍显示限制提示，请稍后再核对。';
        return;
      }
      const retry = gate.attempted && $('retrylimit').checked;
      const action = gate.image || state.autoSend ? '实际发送，无法撤回' : '仅填入，不发送';
      const handling = !gate.attempted ? '从这位继续' : retry ? '重试这位，可能重复发送' : '这位标为待核对，不重发，继续剩余名单';
      if (!confirm('请确认 LINE 已解除限制。\n' + gate.entry.name + '：' + handling + '。\n' + action + '。继续？')) return;
      if (accountScope() !== account || collectDocs().some(d=>d.body && hasLimitNotice(d.body))) return;
      log('已手动核对，' + handling);
      gate.resolve(retry ? 'retry' : 'continue');
    });
    if ($('pause')) $('pause').addEventListener('click', () => {
      if (limitGate?.blocked) return;
      state.paused = !state.paused;
      $('pause').textContent = state.paused ? '继续' : '暂停';
      log(state.paused ? '已暂停' : '继续');
    });
    if ($('stop')) $('stop').addEventListener('click', () => {
      state.stop = true;
      limitGate?.wake?.();
      limitGate?.resolve?.('stop');
      state.paused = false;
      log('已要求停止');
    });
    // 排錯用：列出目前找得到的輸入框，以及名單/標籤的讀取狀況
    if ($('dbg')) $('dbg').addEventListener('click', () => {
      try {
        const info = describeEditors();
        log('── 排错资讯 ──');
        log('  页面上的输入框候选：' + info.editors.length + ' 个');
        for (const e of info.editors.slice(0, 6)) {
          log('    <' + e.tag + '> ph="' + e.ph + '" @' + e.x + ',' + e.y);
        }
        const c2 = findComposer();
        log(c2 ? ('  已找到消息输入框：<' + c2.tagName + '>') : '  ⚠ 找不到消息输入框（请先点一位联系人的「聊天」）');
        const g = tagDialog();
        log(g ? '  ⚠ 目前有未关闭的标签弹窗（可能影响后续操作）' : '  标签弹窗：无残留');
        beacon('debug', { editors: info.editors.length, picked: !!c2, dialogOpen: !!g });
      } catch (err) {
        log('✗ 排错时发生错误：' + ((err && err.message) || err));
      }
    });

    if ($('export')) $('export').addEventListener('click', () => {
      exportResults();
    });
    if ($('expcontacts')) $('expcontacts').addEventListener('click', () => {
      try {
        if (!state.rows.length) {
          log('名单是空的，先抓目前画面上的列…（建议先扫描联系人）');
          state.rows = scanRows();
        }
        log('准备导出 ' + state.rows.length + ' 位…');
        const n = exportContacts();
        if (n) {
          beacon('csvexport', {
            count: n,
            sample: state.rows.slice(0, 15).map((r) => ({ name: r.name, tags: r.tags, date: r.date }))
          });
        }
      } catch (err) {
        log('✗ 导出时发生错误：' + ((err && err.message) || err));
        console.error('[LINE 批量粘贴] 导出错误', err);
      }
    });

    // ---- 批次加標籤 ----
    if ($('taglist')) $('taglist').value = state.tagList || '';
    if ($('taglist')) $('taglist').addEventListener('input', (e) => {
      state.tagList = e.target.value;
      saveSetting('lbp_taglist', state.tagList);
    });
    $('tagname').value = state.tagName || 'VIP';
    if ($('tagname')) $('tagname').addEventListener('input', (e) => {
      state.tagName = e.target.value;
      saveSetting('lbp_tagname', state.tagName);
    });

    // ---- 加標籤預覽 / 開始加標籤 ----
    let lastTagPreview = '';
    function tagSelection() {
      const useManual = $('source').value === 'manual';
      const manual = useManual ? parseTagList($('taglist').value) : [];
      const tag = $('tagname').value.trim();
      const plan = planTags(state.rows, useManual ? [] : applyFilter(rangeRows()), manual, tag);
      const source = useManual ? '手动名单' : '筛选结果';
      return { ...plan, tag, source, key: JSON.stringify([source, tag, plan.pending]) };
    }
    if ($('tagpreview')) $('tagpreview').addEventListener('click', () => {
      if (state.running) return;
      if (!state.rows.length) state.rows = scanRows();
      const p = tagSelection();
      if (!parseTagNames(p.tag).length) return log('请填写标签名称');
      lastTagPreview = p.key;
      log(p.source + ' ' + p.names.length + ' 位，已齐全 ' + p.already.length +
        '，找不到 ' + p.missing.length + '，同名 ' + p.ambiguous.length + '，待加 ' + p.pending.length);
      beacon('tagpreview', { listCount: p.names.length, missing: p.missing.length, already: p.already.length });
    });
    if ($('tagrun')) $('tagrun').addEventListener('click', () => {
      if (state.running) return;
      if (!state.rows.length) state.rows = scanRows();
      const p = tagSelection();
      if (!parseTagNames(p.tag).length || !p.pending.length) return log('请核对标签和名单，没有可处理的对象');
      if (lastTagPreview !== p.key) $('tagpreview').click();
      if (!window.confirm(account + ' · ' + p.source + '：为 ' + p.pending.length + ' 位补加「' + p.tag +
          '」？已跳过 ' + (p.names.length - p.pending.length) + ' 位。')) return;
      lastTagPreview = '';
      runTagBatch(p.pending, p.tag);
    });

    // 各文字框的拖曳把手
    if ($('fnames')) attachGrip($('fnames'), 'lbp_fnames_h', 60, 360);
    attachGrip($('txt'), 'lbp_msg_h', 44, 360);
    attachGrip($('taglist'), 'lbp_taglist_h', 44, 360);
    attachGrip(logEl, 'lbp_records_h', 90, 480, 240);
    if ($('gifttpl')) attachGrip($('gifttpl'), 'lbp_gifttpl_h', 60, 360);
    if ($('giftcodes')) attachGrip($('giftcodes'), 'lbp_giftcodes_h', 60, 360);

    if ($('imgprobe')) $('imgprobe').addEventListener('click', () => {
      try {
        ensureImageFileInput();
        const p = probeImageChannel();
        log('── 发图探测 ──');
        log('  file input：' + p.fileInputs.length + ' 个');
        if (p.fileInputs.length) {
          const fi = findImageFileInput();
          log('  → 选用的 file input：' + (fi ? '已锁定' : '未锁定'));
        }
        log('  输入框状态：' + (findComposer() ? '已找到' : '⚠ 找不到（请先点一位联系人的「聊天」）'));
        for (const f of p.fileInputs) {
          log('    accept="' + f.accept + '" multiple=' + f.multiple + ' 隐藏=' + f.hidden + ' class="' + f.cls + '"');
        }
        log('  输入区按钮：' + p.imgButtons.length + ' 个');
        for (const b of p.imgButtons.slice(0, 20)) {
          log('    [' + b.tag + '] 文字="' + b.text + '" title="' + b.title + '" aria="' + b.aria + '"');
          log('         class="' + b.cls + '"');
        }
        beacon('imgprobe', p);
      } catch (err) {
        log('✗ 发图探测错误：' + ((err && err.message) || err));
      }
    });
    // ---- 批次發圖 ----
    function showImage(img) {
      const prev = $('imgprev'), info = $('imginfo');
      if (!prev || !info) return;
      if (img) {
        prev.src = img.url;
        prev.style.display = 'inline-block';
        info.textContent = img.name + '（' + Math.round(img.size / 1024) + ' KB）';
      } else {
        prev.style.display = 'none';
        prev.removeAttribute('src');
        info.textContent = '尚未选择图片';
      }
    }

    // 開頁時還原上次選的圖（存在 localStorage）
    try {
      const saved = loadSaved(IMG_KEY);
      if (saved && saved.indexOf('data:') === 0) {
        const meta = loadSaved(IMG_KEY + '_meta');
        let name = 'image.png', type = 'image/png';
        try { const m = JSON.parse(meta || '{}'); name = m.name || name; type = m.type || type; } catch (e) {}
        const f = dataUrlToFile(saved, name, type);
        state.image = { file: f, url: saved, name: name, size: f.size };
        showImage(state.image);
      }
    } catch (e) {}

    if ($('imgpick')) $('imgpick').addEventListener('click', () => { if ($('imgfile')) $('imgfile').click(); });
    if ($('imgfile')) $('imgfile').addEventListener('change', async (e) => {
      try {
        const f = e.target.files && e.target.files[0];
        if (!f) return;
        if (f.type.indexOf('image') < 0) return log('⚠ 请选择图片档');
        const url = await fileToDataUrl(f);
        state.image = { file: f, url: url, name: f.name, size: f.size };
        showImage(state.image);
        refresh();
        log('已选择图片：' + f.name + '（' + Math.round(f.size / 1024) + ' KB）');
        if (url.length > 4 * 1024 * 1024) {
          log('  ⚠ 图片较大，重新整理后可能无法自动带回（本次仍可正常发送）');
        } else {
          try {
            saveSetting(IMG_KEY, url);
            saveSetting(IMG_KEY + '_meta', JSON.stringify({ name: f.name, type: f.type }));
          } catch (err) { log('  （图片较大，未保存到浏览器）'); }
        }
      } catch (err) {
        log('✗ 读取图片失败：' + ((err && err.message) || err));
      }
    });
    if ($('imgclear')) $('imgclear').addEventListener('click', () => {
      state.image = null;
      showImage(null);
      saveSetting(IMG_KEY, '');
      saveSetting(IMG_KEY + '_meta', '');
      if ($('imgfile')) $('imgfile').value = '';
      log('已清除图片');
    });
    // 試送一張：對「目前開啟的聊天室」附加並送出圖片，用來驗證上傳管道
    // 試送一張：對「目前開啟的聊天室」送出圖片（LINE 會跳確認彈窗，本工具自動按傳送）
    if ($('imgtest')) $('imgtest').addEventListener('click', async () => {
      try {
        if (state.running) return log('已有工作在进行中，请先停止');
        const img = getImage();
        if (!img) return log('⚠ 请先按「选择图片」选一张图');
        const recipient = currentOpenName();
        if (!recipient) return log('请先打开目标聊天室');
        const selected = scanRows().filter(r=>r.name === recipient);
        if (selected.length !== 1 || isRestricted(selected[0])) return log('请核对聊天室，无法确认唯一且可发送的联系人');
        if (!confirm(account + ' · 当前聊天室 ' + recipient + ' · 确认实发 ' + img.name + '？无法撤回。')) return;
        state.stop = false;
        state.running = true;
        batchTotal = 1;
        state.results = [];
        render();
        log('── 试送图片（LINE 会要求确认，本工具自动处理）──');
        let fi = findImageFileInput();
        if (!fi) { ensureImageFileInput(); await sleep(700); fi = findImageFileInput(); }
        log('  找到 file input：' + (fi ? ('是（accept="' + (fi.getAttribute('accept') || '') + '"）') : '⚠ 否'));
        if (!fi) {
          const ib = findImageButton();
          log('  图片钮：' + (ib ? ('找到（' + ((ib.className || '') + '').toString().slice(0, 40) + '）') : '找不到'));
          return log('  → 找不到上传管道，发图可能不可行');
        }
        if (currentOpenName() !== recipient || accountScope() !== account || state.stop) return log('中止试发');
        const r = await guardedContact(selected[0], async () => {
          if (currentOpenName() !== recipient || accountScope() !== account) throw new Error('聊天室已变动');
          return sendImage(img);
        }, true, false);
        record({idx:selected[0].idx, name:recipient, sentAt:r.sentAt, status:r.status || (r.ok && r.sent ? '成功' : r.ok ? '待核对' : '失败'),
          reason:r.reason || (r.sent ? '图片已发送' : '请核对发送状态')});
        if (r.ok) {
          log('  ✅ 图片已送出（' + r.steps.join(' → ') + '）');
          log('  → 请去聊天室确认图片有出现');
        } else {
          log('  ✗ 失败：' + r.reason);
          log('  步骤：' + r.steps.join(' → '));
        }
        beacon('imgtest', { ok: r.ok, steps: r.steps, reason: r.reason || '',
                            sent: r.sent, previewSeen: !!r.previewSeen,
                            accept: fi.getAttribute('accept') || '' });
      } catch (err) {
        log('✗ 试发错误：' + ((err && err.message) || err));
      } finally { state.running = false; state.stop = false; render(); }
    });
    if ($('imgsend')) $('imgsend').addEventListener('click', () => {
      try {
        if (state.running) return log('已有工作在进行中，请先停止');
        if (!getImage()) return log('⚠ 请先按「选择图片」选一张图');
        if (!state.rows.length) state.rows = scanRows();
        if (!state.rows.length) return log('没有名单，请先扫描联系人');
        const inRange = rangeRows();
        const kept = applyFilter(inRange);
        const entries = kept.map((r) => ({ idx: r.idx, name: r.name, tags: r.tags }));
        log('筛选后将发图给 ' + entries.length + ' 位（原 ' + inRange.length + ' 位）');
        if (!entries.length) return log('⚠ 筛选后没有对象，已中止');
        if (!confirm(account + ' · 确认实发图片 ' + state.image.name + ' 给 ' + entries.length +
            ' 人，无法撤回。\n' + entries.slice(0,3).map(r=>r.name).join('、') + (entries.length>3?'…':''))) return;
        runImageBatch(entries);
      } catch (err) {
        log('✗ 批次发图启动失败：' + ((err && err.message) || err));
      }
    });
    // ---- 🎁 批次禮包碼 ----
    function giftRefreshInfo() {
      const codes = parseCodes($('giftcodes') ? $('giftcodes').value : '');
      const dup = findDuplicateCodes(codes);
      const el = $('giftinfo');
      if (!el) return;
      let s = codes.length ? ('读到 ' + codes.length + ' 个礼包码') : '尚未粘贴礼包码';
      if (dup.length) s += '　⚠ 有 ' + dup.length + ' 个重复：' + dup.slice(0, 3).join('、');
      el.textContent = s;
      el.style.color = dup.length ? '#b71c1c' : '#6a1b9a';
    }

    const archive = legacyArchive();
    $('archive').hidden = !archive.rows.length && !archive.error;
    $('archiveinfo').textContent = archive.error ? '旧版归档无法读取，请先核对历史记录。' :
      '旧版归档 · 所属游戏未知 · ' + archive.rows.length + ' 条（只读）';
    $('exportarchive').hidden = !archive.rows.length;
    if (archive.error) log('⚠ 旧版归档无法读取，请先核对历史记录。', true);
    else if (archive.rows.length) log('⚠ 旧版账本已归档，无法确认所属游戏。请核对旧记录，避免重发。');
    if ($('exportarchive')) $('exportarchive').addEventListener('click', () => exportGiftReport(true));
    if (previous) log('已载入账本，续跑前请重新扫描及预览配对');
    if ($('giftcodes')) $('giftcodes').value = state.giftCodesText || '';
    if ($('giftcodes')) $('giftcodes').addEventListener('input', (e) => {
      state.giftCodesText = e.target.value;
      saveSetting('lbp_gift_codes', state.giftCodesText);
      giftRefreshInfo();
    });
    if ($('gifttpl')) $('gifttpl').value = state.giftTemplate;
    if ($('gifttpl')) $('gifttpl').addEventListener('input', (e) => {
      state.giftTemplate = e.target.value;
      saveSetting('lbp_gift_tpl', state.giftTemplate);
    });
    giftRefreshInfo();

    const filterKey = () => JSON.stringify([$('from').value, $('to').value, state.friendOnly,
      state.filterInclude, state.filterExclude, state.filterNames]);
    if ($('giftpreview')) $('giftpreview').addEventListener('click', () => {
      try {
        if (state.running || accountScope() !== account) return log('请确认账号并等待任务结束');
        state.giftPairs = [];
        const codes = parseCodes($('giftcodes').value);
        if (!codes.length) return log('⚠ 请先粘贴礼包码（一行一个）');
        if (!state.rows.length) state.rows = scanRows();
        if (!state.rows.length) return log('⚠ 没有名单，请先扫描联系人');
        const inRange = rangeRows();
        const kept = applyFilter(inRange);
        const r = buildGiftPairs(codes, kept);
        if (kept.some(row => row.ambiguous || state.rows.filter(x => x.name === row.name).length > 1))
          return log('有同名联系人，请先排除再配对');
        lockedCodes = $('giftcodes').value;
        lockedTemplate = state.giftTemplate;
        lockedFilter = filterKey();
        state.giftPairs = r.pairs;
        state.giftCodes = codes;
        saveGiftState();
        log('── 配对预览 ──');
        log('  名单（依筛选）' + kept.length + ' 位；礼包码 ' + codes.length + ' 个');
        log('  已配对 ' + r.pairs.length + ' 位' +
            (r.unpaired.length ? ('　⚠ 未配对 ' + r.unpaired.length + ' 位（码不够）') : '') +
            (r.unused.length ? ('　⚠ 未使用 ' + r.unused.length + ' 个码') : ''));
        const dup = findDuplicateCodes(codes);
        if (dup.length) log('  ⚠ 重复的码（同一码会给两人）：' + dup.slice(0, 5).join('、'));
        for (const p of r.pairs.slice(0, 15)) {
          log('    ' + p.name + '  ←  ' + p.code);
        }
        if (r.pairs.length > 15) log('    …（其余 ' + (r.pairs.length - 15) + ' 位未列出，可导出对照表查看）');
        log('  ⚠ 这只是预览，尚未发送。确认无误再按「开始发送」。');
        beacon('giftpreview', {
          people: kept.length, codes: codes.length, pairs: r.pairs.length,
          unpaired: r.unpaired.length, unused: r.unused.length, dups: dup.length,
          sample: r.pairs.slice(0, 20)
        });
      } catch (err) {
        log('✗ 配对预览错误：' + ((err && err.message) || err));
      }
    });

    function beginGift(test) {
      if (state.running) return;
      if (!state.giftPairs.length || lockedCodes !== $('giftcodes').value ||
          lockedTemplate !== state.giftTemplate || filterKey() !== lockedFilter || accountScope() !== account)
        return log('请先重新预览配对');
      const current = buildGiftPairs(state.giftCodes, applyFilter(rangeRows())).pairs;
      if (JSON.stringify(current) !== JSON.stringify(state.giftPairs))
        return log('名单已变动，请重新预览配对');
      const queue = pendingGifts(state.giftPairs, state.giftLedger, test);
      if (queue.some(p => state.giftLedger.some(r => r.code === p.code && r.name !== p.name &&
          ['成功','待核对'].includes(r.status)))) return log('部分码已配给其他人，请先导出并核对账本');
      if (!queue.length) return log('没有待处理的配对，请核对账本（已成功或待核对者不重发）');
      if (state.autoSend) {
        const history = legacyArchive();
        const hits = queue.filter(p => history.codes?.has(String(p.code).trim())).length;
        if (history.error && !window.confirm('无法读取旧版归档。请人工核对历史记录，确认不会重复发送后再继续。')) return;
        if (hits && !window.confirm('本次有 ' + hits + ' 个配对的礼包码出现在旧版归档中，所属游戏未知。请在“配对与账本”导出核对。确认仍要继续？')) return;
      }
      if (findDuplicateCodes(state.giftCodes).length && !window.confirm('有重复礼包码，仍要继续吗？')) return;
      if (state.giftLedger.some(r => r.status === '待核对'))
        log('⚠ 待核对的配对已跳过，请导出账本确认');
      const label = state.autoSend ? '实际发送，无法收回' : '仅填入，不送出';
      if (!window.confirm(account + ' · ' + lockedTemplate + '\n' + label + '：' + queue.length + ' 位，' +
          queue.slice(0, 3).map(p => p.name).join('、') + (queue.length > 3 ? '…' : '') + '，继续？')) return;
      runGiftBatch(queue);
    }
    if ($('gifttest')) $('gifttest').addEventListener('click', () => beginGift(true));
    if ($('giftrun')) $('giftrun').addEventListener('click', () => beginGift(false));
    if ($('giftresume')) $('giftresume').addEventListener('click', () => beginGift(false));

    if ($('giftreport')) $('giftreport').addEventListener('click', () => { exportGiftReport(); });

    if ($('giftclearbook')) $('giftclearbook').addEventListener('click', () => {
      if (!window.confirm('确定要清除发送账本吗？清除后「续跑未完成」将无法判断已发送对象。')) return;
      if (state.running) return;
      state.giftPairs = [];
      state.giftLedger = [];
      state.results = [];
      clearGiftState();
      tableEl.replaceChildren();
      $('codehead').hidden = true;
      render();
      log('已清除发送账本');
    });

    const pages = ['text','image','gift','tag'];
    let task = 'text';
    const tested = new Set();
    function selectTask(next) {
      if (state.running || state.scanning) return;
      task = next;
      $('hint').textContent = '';
      // 切换任务不沿用实发开关。
      state.autoSend = $('autosend').checked = false;
      refresh();
    }
    // 只更新统计文字，避免每秒重建整张执行表或重新扫描 LINE。
    let meter = null, meterTimer = null;
    function duration(ms) {
      const seconds = Math.max(0, Math.round(ms / 1000));
      const minutes = Math.floor(seconds / 60);
      return (minutes >= 60 ? Math.floor(minutes / 60) + ' 小时 ' : '') +
        (minutes ? minutes % 60 + ' 分 ' : '') + seconds % 60 + ' 秒';
    }
    function visibilityChange() {
      if (!meter || !state.running) return;
      meter.hidden = document.hidden;
      meter.tick = Date.now();
      meter.lag = false;
      log(document.hidden ? '🟠 检测到页面处于后台，执行速度可能下降。' : '页面已回到前台。');
      paintMeter();
    }
    function paintMeter() {
      const m = meter;
      if (!m) return;
      const now = m.end ?? Date.now();
      const elapsed = Math.max(0, (m.pause ?? now) - m.start - m.pausedMs);
      const count = m.rows.length;
      if (count !== m.count) {
        m.count = count;
        m.last = now;
        m.sampleMs = elapsed;
        const totals = new Map();
        for (const row of m.rows) totals.set(row.status,(totals.get(row.status)||0)+1);
        const extra = ['仅填入','待核对','未发送'].filter(k=>totals.has(k)).map(k=>k+' '+totals.get(k));
        $('completed').textContent = ['成功 '+(totals.get('成功')||0),'失败 '+(totals.get('失败')||0),...extra].join(' · ');
      }
      const avg = count ? m.sampleMs / count : 0;
      const remaining = Math.max(0,m.total-count);
      const paused = m.pause !== null;
      const status = m.end !== null ? (remaining ? '已停止' : '已完成') :
        state.stop ? '正在停止' : paused ? '已暂停' : m.action;
      const slow = m.hidden || m.lag;
      $('meter').classList.toggle('slow', slow || paused);
      $('runlabel').textContent = (paused ? '⏸ ' : slow ? '🟠 ' : '🟢 ') + status + ' · 当前进度 ' + count + ' / ' + m.total;
      $('mean').textContent = '平均耗时 ' + (avg ? (avg/1000).toFixed(1)+' 秒/人' : '待统计');
      const eta = remaining * avg - (elapsed - m.sampleMs);
      $('eta').textContent = '预计剩余 ' + (!remaining ? '0 秒' : m.end !== null || state.stop ? '—' :
        paused ? '暂停估算' : !avg || eta <= 0 ? '估算中' : duration(Math.max(1000,eta)));
      $('visibility').textContent = m.hidden ? (m.lag ? '页面状态：后台计时延迟，执行可能变慢' :
        '检测到页面处于后台，执行速度可能下降。') : m.lag ? '页面状态：前台计时延迟' :
        '页面状态：' + (paused || m.end !== null ? '前台' : '前台正常运行');
      $('lasttime').textContent = m.last === null ? '最近一次处理：暂无' :
        m.end !== null ? '最后处理 ' + new Date(m.last).toLocaleTimeString() :
        '最近一次处理：' + duration(now-m.last) + '前';
    }
    function syncMeter() {
      const now = Date.now();
      if (state.running && (!meter || meter.rows !== state.results)) {
        clearInterval(meterTimer);
        meter = { rows:state.results,total:batchTotal,start:now,tick:now,hidden:document.hidden,
          lag:false,pausedMs:0,pause:null,end:null,count:0,last:null,sampleMs:0,
          action:task === 'tag' ? '正在加标签' : task === 'image' || state.autoSend ? '正在发送' : '正在填入' };
        $('completed').textContent = '成功 0 · 失败 0';
        $('livebatch').appendChild($('meter'));
        $('meter').hidden = false;
        if (document.hidden) visibilityChange();
        meterTimer = setInterval(() => {
          const tick = Date.now();
          if (meter.hidden !== document.hidden) visibilityChange();
          const delayed = tick-meter.tick >= 2500 && !state.paused;
          if (delayed && !meter.lag) log((document.hidden ? '🟠 后台' : '前台') +
            '计时延迟，上次刷新距今 ' + duration(tick-meter.tick) + '。');
          meter.lag = delayed;
          meter.tick = tick;
          paintMeter();
        },1000);
      }
      if (!meter) return;
      if (!state.running && meter.rows !== state.results) {
        clearInterval(meterTimer);
        meter = null;
        $('meter').hidden = true;
        return;
      }
      if (meter.end !== null) return;
      if (state.paused && meter.pause === null) meter.pause = now;
      if (!state.paused && meter.pause !== null) {
        meter.pausedMs += now - meter.pause;
        meter.pause = null;
      }
      if (!state.running) {
        clearInterval(meterTimer);
        meter.end = now;
        $('lastbatch').appendChild($('meter'));
      }
      paintMeter();
    }
    document.addEventListener('visibilitychange',visibilityChange);
    function refresh() {
      syncMeter();
      const busy = state.running || state.scanning;
      const scope = rangeRows();
      const rows = applyFilter(scope);
      const n = rows.length;
      const manual = task === 'tag' && $('source').value === 'manual';
      const gift = task === 'gift';
      const image = task === 'image';
      const tag = task === 'tag';
      const sending = image || (!tag && state.autoSend);
      const summary = $('summary');
      const toggle = (id,show) => { $(id).hidden = !show; };
      for (const key of pages) {
        toggle(key+'page', key === task);
        $(key+'tab').setAttribute('aria-selected', String(key === task));
      }
      root.querySelector('.note').className = 'note ' + task;
      toggle('filters',!manual);
      toggle('fpreview',!manual);
      toggle('manual',manual);
      toggle('mode', !image && !tag && !busy);
      toggle('delay', !tag);
      $('scanall').textContent = state.scanning ? '扫描中…' : scanned ? '重新扫描' : '开始扫描';
      const exclusions = scope.length - n;
      $('numbers').textContent = '已扫描 ' + state.rows.length + (manual ? ' · 手动名单不套用筛选' :
        '　符合 ' + n + '　排除 ' + exclusions + (scope.length < state.rows.length ? '　范围外 ' + (state.rows.length-scope.length) : ''));
      const first = Math.max(1, parseInt($('from').value,10) || 1);
      const last = parseInt($('to').value,10);
      const names = parseNameList(state.filterNames).length;
      const allRows = first === 1 && (!(last > 0) || (state.rows.length && last >= state.rows.length));
      $('rangelabel').textContent = (names ? '指定名单 ' + names + ' 人' : '指定名单与范围') + ' · ' +
        (allRows ? '全部联系人' : '第 ' + first + ' 位至' + (last > 0 ? '第 ' + last + ' 位' : '最后一位'));
      $('reasons').hidden = manual || !showReasons;
      $('fpreview').textContent = showReasons ? '收起原因' : '查看原因';
      $('filterlabel').textContent = $('filters').open ? '筛选条件' :
        [state.friendOnly ? '有标签的好友' : '全部类型',state.filterInclude,'排除 ' + (state.filterExclude || '无'),$('rangelabel').textContent].filter(Boolean).join(' · ');
      if (!$('reasons').hidden) {
        const s = filterStats(scope);
        const counts = new Map();
        for (const r of rows) for (const t of String(r.tags || '').split(/\s+/).filter(Boolean)) counts.set(t,(counts.get(t)||0)+1);
        const reasons = [
          [s.byRestricted, '属于“只传讯的用户”，LINE 不允许主动联系'],
          [s.byFriendOrTag, '不是好友或没有标签'],
          [s.byNames, 'LINE 名称不在你填写的指定名单中'],
          [s.byInclude, '标签或类型不含“只发给”中的任何关键词'],
          [s.byExclude, '名称、标签或类型包含“排除”中的关键词']
        ].filter(([count]) => count).map(([count,why]) => count + ' 人：' + why);
        const tags = [...counts].sort((a,b)=>b[1]-a[1]).slice(0,8).map(([k,v])=>k+'（'+v+' 人）');
        if (!reasons.length) reasons.push(scope.length ? '所选范围内无人被排除' : '所选范围内没有联系人');
        if (tags.length) reasons.push('符合条件的标签：' + tags.join('、'));
        $('reasons').textContent = reasons.join('\n');
      }
      const plan = tag ? tagSelection() : {pending:[],already:[],missing:[],ambiguous:[]};
      $('tagstats').textContent = '已有 ' + plan.already.length + ' · 未找到 ' + plan.missing.length +
        ' · 同名 ' + plan.ambiguous.length + ' · 待添加 ' + plan.pending.length;
      const codes = parseCodes($('giftcodes').value);
      const valid = gift && state.giftPairs.length && lockedCodes === $('giftcodes').value &&
        lockedTemplate === state.giftTemplate && lockedFilter === filterKey() &&
        JSON.stringify(state.giftPairs) === JSON.stringify(buildGiftPairs(codes,rows).pairs);
      const pending = valid ? pendingGifts(state.giftPairs,state.giftLedger,false) : [];
      const test = valid ? pendingGifts(state.giftPairs,state.giftLedger,true) : [];
      const resume = valid && pending.length < state.giftPairs.length;
      $('paircount').textContent = (valid ? '已锁定 ' + state.giftPairs.length + ' 对' : '请预览配对') +
        (n > codes.length ? ' · 缺 ' + (n-codes.length) + ' 个码' : codes.length > n ? ' · 多 ' + (codes.length-n) + ' 个码' : '');
      if (gift) $('pairs').textContent = '账本 ' + state.giftLedger.length + ' 条 · 待核对 ' +
        state.giftLedger.filter(r=>r.status==='待核对').length + '\n' +
        (valid ? state.giftPairs.map(p => p.name+' ← '+p.code).join('\n') : '');
      const remaining = task === 'text' && sending ? rows.filter(r => !tested.has(r.name)) : rows;
      const total = tag ? plan.pending.length : gift ? pending.length : remaining.length;
      summary.className = sending ? 'warn' : '';
      summary.hidden = state.running && !state.stop;
      summary.textContent = state.scanning ? '正在扫描联系人…' : state.running ? '正在停止，当前对象可能完成' :
        (tag ? '仅修改标签' : sending ? '实际发送，无法撤回' : '仅填入，不发送') + ' · ' + total + ' 人';
      toggle('trial',!busy && task === 'text' && sending && !tested.size);
      $('trial').textContent = '实发测试 ' + Math.min(3,n || 3) + ' 人';
      toggle('start',!busy && task === 'text');
      toggle('imgsend',!busy && image);
      toggle('gifttest',!busy && gift && sending && test.length > 0);
      toggle('giftrun',!busy && gift && !resume);
      toggle('giftresume',!busy && gift && resume);
      toggle('tagrun',!busy && tag);
      const blocked = !!limitGate?.blocked && !state.stop;
      toggle('limitnotice', blocked);
      toggle('hint', !blocked);
      toggle('limitresume', blocked);
      toggle('pause',state.running && !state.stop && !blocked);
      if (blocked) {
        const gate = limitGate;
        const live = gate.image || state.autoSend;
        $('limitmessage').textContent = '检测到消息限制，已暂停。' + gate.entry.name +
          (gate.attempted ? ' 的发送结果待核对，默认不重发。' : ' 尚未发送。') +
          '解除后点击“核对填入”' + (live ? '，继续实发。' : '，继续仅填入。');
        toggle('retrybox',gate.attempted);
        $('retrylimit').disabled = !gate.resolve;
        $('limitresume').disabled = !gate.resolve;
      }
      toggle('stop',state.running && !state.stop);
      toggle('progress',state.running);
      $('progress').max = batchTotal || 1;
      $('progress').value = state.results.length;
      $('gifttest').textContent = '实发测试 ' + test.length + ' 人';
      const label = (sending ? '核对发送' : '核对填入') + ' · ' + total + ' 人';
      for (const id of ['start','imgsend','giftrun']) $(id).textContent = label;
      $('giftresume').textContent = '继续' + (sending ? '发送' : '填入') + ' · ' + total + ' 人';
      $('tagrun').textContent = '核对标签 · ' + total + ' 人';
      const ready = !busy && total > 0 && (gift ? valid : image ? !!state.image : tag ?
        parseTagNames(plan.tag).length : state.text.trim());
      for (const id of ['trial','start','imgsend','giftrun','gifttest','giftresume','tagrun']) $(id).disabled = !ready;
      const available = [true,state.rows.length,manual ? 0 : n,state.results.length,state.giftLedger.length];
      [...$('exports').options].forEach((o,i)=>o.disabled = !available[i]);
      $('exports').disabled = busy;
      if ($('exports').selectedOptions[0]?.disabled) $('exports').value = '';
      $('downloadcsv').disabled = busy || !$('exports').value;
    }
    if ($('texttab')) $('texttab').addEventListener('click', () => selectTask('text'));
    if ($('imagetab')) $('imagetab').addEventListener('click', () => selectTask('image'));
    if ($('gifttab')) $('gifttab').addEventListener('click', () => selectTask('gift'));
    if ($('tagtab')) $('tagtab').addEventListener('click', () => selectTask('tag'));
    if ($('cleartext')) $('cleartext').addEventListener('click', () => {
      $('txt').value = '';
      $('txt').dispatchEvent(new Event('input',{bubbles:true}));
    });
    if ($('insertcode')) $('insertcode').addEventListener('click', () => {
      const t = $('gifttpl');
      t.setRangeText('{CODE}', t.selectionStart,t.selectionEnd,'end');
      t.dispatchEvent(new Event('input',{bubbles:true}));
      t.focus();
    });
    if ($('trial')) $('trial').addEventListener('click',async () => {
      const trial = applyFilter(rangeRows()).slice(0,3);
      if (!trial.length || tested.size || !state.text.trim() || !state.autoSend || state.running) return;
      if (!confirm(account + ' · 确认实发测试 ' + trial.length + ' 人，无法撤回。\n' +
          trial.map(r=>r.name).join('、') + '\n' + state.text)) return;
      await runBatch(trial);
      for (const rec of state.results) if (['成功','待核对'].includes(rec.status)) tested.add(rec.name);
      refresh();
    });
    if ($('downloadcsv')) $('downloadcsv').addEventListener('click',()=>{
      const choice = $('exports').value;
      if (choice === 'filtered') exportContacts(applyFilter(rangeRows()));
      else if (choice) $({all:'expcontacts',results:'export',codes:'giftreport'}[choice]).click();
    });
    const filterPanel = $('filters'); if (filterPanel) filterPanel.addEventListener('toggle',refresh);
    root.addEventListener('input',e=>{
      if (e.target.id === 'txt') tested.clear();
      refresh();
    });
    root.addEventListener('change',refresh);
    root.addEventListener('click',e=>{
      if (!e.target.closest('button')) return;
      if (['imgprobe','dbg','tagpreview'].includes(e.target.id)) $('records').open = true;
      refresh();
    });
    onRender = refresh;
    $('autosend').checked = state.autoSend = false;
    if (demo) {
      root.querySelector('.hd small').textContent = '离线演示 · 模拟数据';
      $('finc').value = state.filterInclude = 'VIP';
      $('txt').value = state.text = '你好，周末活动已开放报名！\n回复「参加」即可获取活动详情。';
      root.addEventListener('click',e=>{
        if (['start','trial','imgtest','imgsend','tagrun','giftrun','gifttest','giftresume','scan','imgprobe'].includes(e.target.id)) {
          e.stopImmediatePropagation();
          $('hint').textContent = '离线演示，不会执行真实操作。';
        }
      },true);
    }
    log(demo ? '离线演示，仅使用模拟数据' : '面板已就绪，请点击“开始扫描”。');
    render();
  }


  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildPanel, { once: true });
  } else {
    buildPanel();
  }
})();
