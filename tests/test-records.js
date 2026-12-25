// Offline integration test. All names, codes and LINE notices are simulated.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
(async()=>{
  const browser = await chromium.launch({channel:'msedge',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1100,height:1550},deviceScaleFactor:1.5});
    page.setDefaultTimeout(8000);
    const errors=[];
    page.on('pageerror',e=>{errors.push(e);console.error(e);});
    const url='http://localhost/demo/contact';
    await page.route('**/*',r=>r.request().url()===url ?
      r.fulfill({contentType:'text/html',body:'<body><textarea></textarea></body>'}):r.abort());
    await page.goto(url);
    await page.evaluate(()=>localStorage.setItem('lbp_gift_state_v1',
      JSON.stringify({ledger:[{name:'Demo',code:'ARCHIVED',status:'成功'}]})));
    const src=fs.readFileSync(path.join(__dirname,'../snippet/line-bulk-paste.js'),'utf8');
    await page.addScriptTag({content:src.replace("    logEl = $('log');", `
      const names=['示例玩家 A','示例玩家 B','示例玩家 C','示例玩家 D','示例玩家 E','示例玩家 F'];
      const contacts=names.map((name,i)=>({name,idx:i+1,tags:'VIP',type:'好友'}));
      scanRows=()=>contacts;
      scrollLoadAll=async()=>({collected:contacts});
      const mock=document.querySelector('textarea');
      let selected;
      openChat=async entry=>{
        selected=entry;
        if(entry.idx===3){
          const banner=document.createElement('div');
          banner.setAttribute('role','alert');
          banner.textContent='已達短時間內可發送的訊息數量上限，請稍後再試';
          document.body.append(banner);
        }
      };
      waitComposer=async()=>mock;
      editorTarget=()=>mock;
      currentOpenName=()=>selected.name;
      insertText=async(_,v)=>{mock.value=v};
      mock.onkeydown=()=>{mock.value=''};
      composerEmpty=async()=>!mock.value;
      window.demoRun=()=>{
        state.intervalSec=1;
        lockedTemplate='Demo {CODE}';
        runGiftBatch(state.rows.map(r=>({...r,code:'DEMO-00'+r.idx})));
      };
      window.demoState=state;
      logEl = $('log');`)});
    const el=id=>page.locator('#'+id);
    await el('gifttab').click();
    await el('scanall').click();
    await page.waitForFunction(()=>demoState.rows.length===6&&!demoState.scanning);
    await el('autosend').click();
    await page.evaluate(()=>demoRun());
    await el('limitresume').waitFor({state:'visible'});
    const log=el('log');
    const events=await log.locator('.event').allTextContents();
    let pos=-1;
    for(const key of ['旧版账本','面板已就绪','扫描载入','第 1 轮','第 2 轮','收集到 6 位','前 3 位','后 3 位','自动发送','开始处理礼包码','检测到消息限制']){
      const next=events.findIndex((v,i)=>i>pos && v.includes(key));
      assert(next>pos,key);
      pos=next;
    }
    assert.equal(await log.locator('.processing').count(),1);
    assert.equal(await page.evaluate(()=>demoState.results.length),2);
    assert.equal(await log.locator('.alert div').evaluate(e=>getComputedStyle(e).color),'rgb(193, 18, 31)');
    assert(await log.evaluate(e=>e.scrollHeight-e.scrollTop-e.clientHeight<2));
    if(process.env.RECORDS_PREVIEW){
      await log.evaluate(e=>e.style.height=Math.min(480,e.scrollHeight+2)+'px');
      await el('records').screenshot({path:process.env.RECORDS_PREVIEW});
    }
    await el('stop').click();
    await page.waitForFunction(()=>!demoState.running);
    assert.equal(await log.locator('.processing').count(),0);
    assert.equal(errors.length,0);
    console.log('PASS: scan history, archive notice, gift rows, red limit warning and stop in a single table');
  } finally {await browser.close();}
})().catch(e=>{console.error(e); process.exitCode=1;});
