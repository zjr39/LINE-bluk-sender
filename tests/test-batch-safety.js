// Offline regression tests. Replace browser I/O before the panel can initialize.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const file = process.argv[2] || require('node:path').join(__dirname, '../snippet/line-bulk-paste.js');
const source = fs.readFileSync(file, 'utf8');
const cut = source.lastIndexOf("  if (document.readyState");
assert(cut > 0);
const data = new Map();
const ledgerKey = 'lbp_gift_state_v2:/demo';
data.set(ledgerKey, JSON.stringify({pairs:[],ledger:[
  {name:'Sample',code:'001',status:'待核對'},
  {name:'Draft',code:'002',status:'僅填入'}
]}));
const sandbox = {
  console: { log() {}, table() {} },
  location: { pathname: '/demo/contacts' },
  window: { localStorage: {
    getItem: k => data.get(k), setItem: (k,v) => data.set(k,v), removeItem: k => data.delete(k)
  } },
  setTimeout: fn => fn()
};
vm.runInNewContext(source.slice(0,cut).replace('const composerText', 'let composerText') + `
  log = render = beacon = () => {};
  const people = Array.from({length:126}, (_,i) => ({name:'Demo'+i,idx:i+1,tags:'VIP',type:'好友'}));
  scanRows = () => people.slice(0,20);
  scrollLoadAll = async () => ({collected:people});
  const sent = [];
  let current = '', text = '';
  openChat = async entry => { current = entry.name; };
  currentOpenName = () => current;
  waitComposer = async () => ({});
  editorTarget = x => x;
  insertText = async (_,v) => { text = v; };
  composerText = () => text;
  sendMessage = async () => { sent.push(current); return {ok:true}; };
  Object.assign(window, {state, planTags, pendingGifts, runGiftBatch, sent, scanUntilStable, missingTags});
})();`,sandbox);
(async () => {
  const { state, planTags, pendingGifts, runGiftBatch, sent, scanUntilStable, missingTags } = sandbox.window;
  assert.equal(state.giftLedger[0].status,'待核对');
  assert.equal(state.giftLedger[1].status,'仅填入');
  assert.equal(pendingGifts(state.giftLedger,state.giftLedger).length,1);
  const saved = state.giftLedger;
  state.giftLedger = [];
  const rows = (await scanUntilStable({maxPasses:2})).collected;
  assert.equal(rows.length,126);
  assert.equal(rows[125].idx,126);
  assert.equal(planTags(rows,rows.slice(5,23),[],'VIP,B').pending.length,18);
  assert.equal(missingTags(rows[0],'VIP,B,B').join(','),'B');
  assert.equal(planTags(rows,rows,[],'VIP').pending.length,0);
  assert.equal(planTags(rows,rows,['absent'],'B').missing.length,1);
  assert.equal(planTags([...rows,rows[0]],rows,['Demo0'],'B').pending.length,0);
  const pairs = state.giftPairs = rows.slice(0,18).map(r=>({...r,code:'00'+r.idx}));
  const pending = test => pendingGifts(pairs,state.giftLedger,test);
  state.autoSend = false;
  await runGiftBatch(pending(true));
  assert.equal(sent.length,0);
  assert.equal(pending(false).length,18);
  assert.equal(state.giftLedger[0].status,'仅填入');
  state.autoSend = true;
  await runGiftBatch(pending(true));
  assert.equal(sent.length,3);
  assert.equal(state.giftPairs.length,18);
  assert.equal(pending(true).length,0);
  assert.equal(pending(false).length,15);
  await runGiftBatch(pending(false));
  assert.equal(sent.length,18);
  assert.equal(new Set(sent).size,18);
  assert.equal(pending(false).length,0);
  assert.equal(pendingGifts([{...pairs[0],code:'other'}], state.giftLedger).length,1);
  assert.equal(pendingGifts(pairs,[{...pairs[1],status:'待核对'}]).length,17);
  assert.equal(JSON.parse([...data.values()].pop()).pairs.length,18);
  state.giftLedger.push(...saved);
  state.autoSend = false;
  await runGiftBatch([{name:'Extra',code:'003'}]);
  const stored = JSON.parse(data.get(ledgerKey)).ledger;
  assert.equal(stored.find(r=>r.name==='Sample').status,'待核對');
  assert.equal(stored.find(r=>r.name==='Extra').status,'僅填入');
  console.log('Offline scan, tagging, gift trial, draft, ledger and resume checks passed');
})().catch(e=>{ console.error(e); process.exitCode=1; });
