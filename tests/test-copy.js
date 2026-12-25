// Run with Playwright + Edge. All content is synthetic, clipboard writes stay in the test.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
(async()=>{
  const b=await chromium.launch({channel:'msedge',headless:true});
  try {
    const page=await b.newPage();
    page.setDefaultTimeout(3000);
    await page.route('**/*',r=>r.request().url()==='http://localhost/'?
      r.fulfill({contentType:'text/html',body:'<body style="user-select:none"><textarea id="outside"></textarea></body>'}):r.abort());
    await page.goto('http://localhost/');
    await page.evaluate(()=>{
      window.copied=[];
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>copied.push(t)}});
      document.addEventListener('keydown',e=>{if(e.ctrlKey) e.preventDefault();});
      document.addEventListener('contextmenu',e=>e.preventDefault());
      document.addEventListener('copy',e=>{e.preventDefault();e.clipboardData.setData('text/plain','blocked');});
    });
    const src=fs.readFileSync(process.argv[2]||path.join(__dirname,'../snippet/line-bulk-paste.js'),'utf8');
    await page.addScriptTag({content:src.replace("    logEl = $('log');","    window.app={state,render}; logEl = $('log');")});
    const result=await page.evaluate(()=>{
      const root=document.querySelector('#lbp-host').shadowRoot;
      const field=root.querySelector('#txt');
      field.value='前段\n测试🌿\n尾段';
      field.focus();
      field.setSelectionRange(3,7);
      window.simulate=el=>{
        const data=new DataTransfer();
        el.dispatchEvent(new ClipboardEvent('copy',{composed:true,bubbles:true,cancelable:true,clipboardData:data}));
        return data.getData('text/plain');
      };
      return simulate(field);
    });
    console.log('Selected text:',result);
    assert.equal(result,'测试🌿');
    const q=id=>page.locator('#'+id);
    await q('copytext').click();
    assert.deepEqual(await page.evaluate(()=>copied),['测试🌿']);
    const checks=await page.evaluate(async()=>{
      const root=document.querySelector('#lbp-host').shadowRoot;
      const get=id=>root.getElementById(id);
      const result=[];
      for(const [id,btn] of Object.entries({txt:'copytext',giftcodes:'copycodes',gifttpl:'copytpl',fnames:'copynames',taglist:'copytags'})){
        const field=get(id);
        field.value='示例\n0001';
        field.setSelectionRange(0,0);
        get(btn).click();
        result.push(copied.pop());
        field.setSelectionRange(3,7);
        result.push(simulate(field));
        get(btn).click();
        result.push(copied.pop());
      }
      const txt=get('txt');
      for (const key of ['a','c','Insert']) {
        if (!txt.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,composed:true,cancelable:true,ctrlKey:true,key}))) throw Error('blocked '+key);
      }
      for (const type of ['contextmenu','paste']) {
        if (!txt.dispatchEvent(new Event(type,{bubbles:true,composed:true,cancelable:true}))) throw Error('blocked '+type);
      }
      for(const mode of ['scanning','running']){
        app.state[mode]=true;
        app.render();
        if (!txt.readOnly || txt.disabled || get('copytext').disabled || !get('cleartext').disabled) throw Error('lock '+mode);
        get('copytext').click();
        if (copied.pop() !== '0001') throw Error('copy '+mode);
        app.state[mode]=false;
        app.render();
      }
      if (txt.readOnly || simulate(document.getElementById('outside'))!=='blocked') throw Error('isolation');
      return result;
    });
    assert.deepEqual(checks,Array(5).fill(['示例\n0001','0001','0001']).flat());
    await q('txt').focus();
    await page.keyboard.press('Control+a');
    assert.equal(await q('txt').evaluate(f=>f.selectionEnd-f.selectionStart),7);
    console.log('PASS: selection, full text, five fields, shortcuts, read-only, page isolation');
  } finally {await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
