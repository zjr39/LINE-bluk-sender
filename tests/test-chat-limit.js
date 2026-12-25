// Offline Edge integration test. Requires Playwright, blocks all remote requests.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
(async () => {
  const browser = await chromium.launch({channel:'msedge',headless:true});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror',e=>{ errors.push(e); console.error(e); });
    page.setDefaultTimeout(5000);
    await page.route('**/*',r=>r.request().url()==='http://localhost/' ?
      r.fulfill({contentType:'text/html',body:'<body></body>'}) : r.abort());
    await page.goto('http://localhost/');
    const source = fs.readFileSync(process.argv[2] || path.join(__dirname,'../snippet/line-bulk-paste.js'),'utf8');
    await page.addScriptTag({content:source.replace('    logEl =', `
      const mock = document.createElement('textarea');
      document.body.append(mock);
      const rows = ['A','B','C'].map((name,i)=>({name,idx:i+1,tags:'VIP',type:'好友'}));
      state.rows = rows;
      state.intervalSec = 0;
      state.text = 'demo';
      window.t = {state,rows,runBatch,runGiftBatch,runImageBatch,attempts:[],fallback:0};
      let selected;
      openChat = async r => { selected = r; };
      waitComposer = async () => mock;
      editorTarget = () => mock;
      currentOpenName = () => selected.name;
      insertText = async (_,v) => { mock.value = v; };
      composerEmpty = async () => !mock.value;
      findSendButton = () => ({ click(){t.fallback++;} });
      const attempt = () => {
        t.attempts.push(selected.name);
        if (t.block) { t.block=false; t.show(); } else mock.value='';
      };
      mock.onkeydown = attempt;
      getImage = () => ({name:'demo'});
      applyImageToInput = () => {attempt();return {ok:true};};
      window.confirm = () => true;
      logEl =`)});
    const el=id=>page.locator('#'+id);
    const waitPause=()=>page.waitForFunction(()=>!document.getElementById('lbp-host').shadowRoot.getElementById('limitresume').disabled &&
      !document.getElementById('lbp-host').shadowRoot.getElementById('limitresume').hidden);
    const done=()=>page.waitForFunction(()=>!t.state.running);
    const attempts=()=>page.evaluate(()=>t.attempts);
    const records=()=>el('body').locator('tr').evaluateAll(rows=>rows.filter(r=>r.cells.length>1)
      .map(r=>Array.from(r.cells,c=>c.textContent)));
    const time=/^\d{2}:\d{2}:\d{2}$/;
    await page.evaluate(()=>{
      const banner=document.createElement('div');
      banner.setAttribute('role','alert');
      document.body.append(banner);
      t.show=()=>{banner.innerHTML='已達短時間內可發送的<b>訊息數量上限</b>，請稍後再試';};
      t.hide=()=>{banner.textContent='';};
      t.show();
      t.runBatch(t.rows);
    });
    await waitPause();
    assert.equal(await el('records').evaluate(e=>e.open),true);
    assert.equal(await el('pause').isVisible(),false);
    assert.equal(await el('log').locator('div').filter({hasText:'检测到消息限制'}).first().evaluate(e=>getComputedStyle(e).color),'rgb(193, 18, 31)');
    await el('limitresume').click();
    await page.evaluate(()=>t.hide());
    await page.waitForTimeout(450);
    assert.equal(await page.evaluate(()=>t.state.paused),true);
    await el('limitresume').click();
    await done();
    assert.deepEqual(await page.evaluate(()=>t.state.results.map(r=>r.status)),['仅填入','仅填入','仅填入']);
    assert.deepEqual((await records()).map(r=>r[2]),['—','—','—']);
    assert.equal(await el('codehead').isVisible(),false);
    await page.evaluate(()=>{ t.state.autoSend=true; t.block=true; t.runBatch(t.rows); });
    await waitPause();
    await page.evaluate(()=>t.hide());
    await page.waitForTimeout(350);
    assert.deepEqual(await attempts(),['A']);
    await el('limitresume').click();
    await done();
    assert.deepEqual(await attempts(),['A','B','C']);
    assert.equal(await page.evaluate(()=>t.state.results[0].status),'待核对');
    const textRows=(await records()).slice(3);
    assert.equal(textRows.length,3);
    assert.equal(textRows[0][2],'—');
    assert.match(textRows[1][2],time);
    assert.equal(await page.evaluate(()=>t.fallback),0);
    await page.evaluate(()=>{t.attempts=[]; t.block=true; t.runGiftBatch(t.rows.map((r,i)=>({...r,code:'00'+i})));});
    await waitPause();
    await page.evaluate(()=>t.hide());
    await el('retrylimit').check();
    await el('limitresume').click();
    await done();
    assert.deepEqual(await attempts(),['A','A','B','C']);
    assert.equal(await el('records').locator('table').count(),1);
    assert.equal(await el('codehead').isVisible(),true);
    const gifts=(await records()).slice(6);
    assert.deepEqual(gifts.map(r=>[r[1],r[3]]),[['A','000'],['B','001'],['C','002']]);
    for (const row of gifts) assert.match(row[2],time);
    assert.equal(await el('log').evaluate(e=>e.scrollWidth<=e.clientWidth),true);
    await page.evaluate(()=>{t.attempts=[];t.block=true;t.runImageBatch(t.rows);});
    await waitPause();
    await el('stop').click();
    await done();
    assert.deepEqual(await attempts(),['A']);
    assert.equal(await page.evaluate(()=>t.state.results[0].status),'待核对');
    await page.evaluate(()=>{
      t.hide();
      const bubble=document.createElement('div');
      bubble.className='chat-message';
      bubble.textContent='已達短時間內可發送的訊息數量上限，請稍後再試';
      document.body.append(bubble);
      t.state.autoSend=false;
      t.runBatch(t.rows.slice(0,1));
    });
    await done();
    assert.equal(errors.length,0);
    console.log('PASS: visible warning, manual-only resume, no fallback, draft, text, gift retry, image stop and chat exclusion');
  } finally { await browser.close(); }
})().catch(e=>{ console.error(e); process.exitCode=1; });
