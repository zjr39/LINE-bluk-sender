// Run with Playwright + Edge. Fake origin, clocks, contacts and chat controls only.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
(async()=>{
  const browser = await chromium.launch({channel:'msedge', headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1160,height:900}});
    page.setDefaultTimeout(4000);
    const errors=[];
    page.on('pageerror',e=>{console.error(e);errors.push(e);});
    await page.route('**/*',r=>r.request().url()==='http://localhost/gameA/contact'?
      r.fulfill({contentType:'text/html',body:'<body></body>'}):r.abort());
    await page.goto('http://localhost/gameA/contact');
    const source=fs.readFileSync(process.argv[2]||path.join(__dirname,'../snippet/line-bulk-paste.js'),'utf8');
    const legacy=JSON.stringify({ledger:[{name:'Demo',code:'001',status:'成功'},
      {name:'Demo',code:'002',status:'成功',reason:'已填入，未送出'}]});
    await page.evaluate(old=>{
      localStorage.setItem('lbp_gift_state_v1',old);
      localStorage.setItem('lbp_gift_state_v2:/gameB',JSON.stringify({pairs:[],ledger:[{code:'NEW'}]}));
      window.dialogs=[];
      window.confirm=msg=>{dialogs.push(msg);return false;};
      window.now=100000;
      Date.now=()=>window.now;
      window.hiddenFlag=false;
      Object.defineProperty(document,'hidden',{get:()=>window.hiddenFlag});
    },legacy);
    await page.addScriptTag({content:source.replace("    logEl = $('log');", `
      window.test={state,record,render,openChat,guardedContact,
        begin(n){batchTotal=n; state.results=[];state.running=true;render();},
        chat(){
          const b=document.createElement('button');
          document.body.append(b);
          scanRows=()=>[{name:'Demo',button:b,type:'好友'}];
          let count=0;
          currentOpenName=()=>++count>1?'Demo':'Other';
          findComposer=()=>b;
        }
      };
      state.rows=[{name:'Demo',idx:1,tags:'VIP',type:'好友'}];
      logEl = $('log');`)});
    const q=id=>page.locator('#'+id);
    const click=id=>q(id).evaluate(e=>e.click());
    const read=id=>q(id).textContent();
    await click('gifttab');
    assert.match(await read('archiveinfo'),/2 条/);
    const download=page.waitForEvent('download');
    await click('exportarchive');
    const csv=fs.readFileSync(await (await download).path(),'utf8');
    assert(csv.includes('001') && csv.includes('002') && !csv.includes('NEW'));
    await click('autosend');
    for(const code of ['NEW','002','001']){
      await q('giftcodes').fill(code);
      await click('giftpreview');await click('giftrun');
      const d=await page.evaluate(()=>dialogs.pop());
      if(code==='001') assert.match(d,/旧版归档/);
      else assert.match(d,/实际发送/);
    }
    assert.equal(await page.evaluate(()=>localStorage.getItem('lbp_gift_state_v1')),legacy);
    assert.equal(await page.evaluate(()=>test.state.giftLedger.length),0);
    await click('texttab');await click('autosend');
    await q('txt').fill('离线测试 · 模拟数据');
    await page.evaluate(()=>{
      test.state.rows=Array.from({length:138},(_,i)=>({name:'Demo'+i,idx:i+1,tags:'VIP',type:'好友'}));
      test.begin(138);
      for(let i=1;i<=58;i++){
        now+=12300;
        test.record({idx:i,name:'Demo'+i,status:i===3?'失败':'成功'});
      }
      now+=3000;
      test.render();
    });
    assert.match(await read('runlabel'),/58 \/ 138/);
    assert.match(await read('mean'),/12.3/);
    assert.match(await read('completed'),/成功 57 · 失败 1/);
    assert.match(await read('eta'),/16 分 21 秒/);
    assert.match(await read('lasttime'),/3 秒前/);
    if(process.env.METER_PREVIEW) await page.locator('.panel').screenshot({path:'progress-preview.png'});
    await click('pause');
    await page.evaluate(()=>{now+=60000;test.render();});
    assert.match(await read('eta'),/暂停/);
    await click('pause');
    await page.evaluate(()=>{now+=9300;test.record({status:'仅填入'});hiddenFlag=true;document.dispatchEvent(new Event('visibilitychange'));});
    assert.match(await read('mean'),/12.3/);
    assert.match(await read('visibility'),/后台/);
    await page.evaluate(()=>{now+=95000;});
    await page.waitForFunction(()=>document.getElementById('lbp-host').shadowRoot.getElementById('visibility').textContent.includes('后台计时延迟'));
    assert.match(await read('lasttime'),/1 分 35 秒前/);
    await page.evaluate(()=>{hiddenFlag=false;document.dispatchEvent(new Event('visibilitychange'));test.state.running=false;test.render();});
    assert.match(await read('runlabel'),/已停止/);
    const waits=await page.evaluate(async()=>{
      const waits=[], timer=window.setTimeout;
      window.setTimeout=(fn,ms,...args)=>{waits.push(ms);return timer(fn,0,...args);};
      test.chat();test.begin(2);test.state.intervalSec=4;
      const row={idx:1,name:'Demo'};
      await test.guardedContact(row,async()=>{await test.openChat(row);return {status:'成功'};});
      window.setTimeout=timer;
      return waits;
    });
    assert.equal(waits.filter(ms=>ms===4000).length,1);
    assert(waits.filter(ms=>ms===150).length>=2);
    assert.equal(errors.length,0);
    console.log('PASS: legacy archive, game isolation, overlap checks, elapsed/ETA, pause, visibility, lag, chat readiness and interval');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
