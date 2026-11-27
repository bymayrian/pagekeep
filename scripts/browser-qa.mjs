// Optional browser integration check. Set PAGEKEEP_PLAYWRIGHT to a local Playwright index.mjs.
// Run scripts/ui-fixture.mjs first. Uses only a new, temporary Chrome profile.
import { mkdtemp, mkdir, writeFile, readFile, cp } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(pathToFileURL(process.env.PAGEKEEP_PLAYWRIGHT).href);
const folder = path.resolve('output/playwright'); await mkdir(folder,{recursive:true});
// Grant only the test fixture origin in a temporary copy. Native Chrome permission UI
// remains part of first-use setup in the shipped extension; this seeds its accepted state.
const testExtension=await mkdtemp(path.join(os.tmpdir(),'pagekeep-extension-'));
await cp(path.resolve('extension'),testExtension,{recursive:true});
const manifest=JSON.parse(await readFile(path.join(testExtension,'manifest.json'),'utf8'));
manifest.host_permissions.push('http://127.0.0.1:38478/*');
await writeFile(path.join(testExtension,'manifest.json'),JSON.stringify(manifest));
const context = await chromium.launchPersistentContext(await mkdtemp(path.join(os.tmpdir(),'pagekeep-browser-')), { channel:'chrome', headless:false, viewport:{width:1400,height:1000}, deviceScaleFactor:1, args:['--enable-unsafe-extension-debugging'], ignoreDefaultArgs:['--disable-extensions'] });
const cdp = await context.browser().newBrowserCDPSession();
const { id } = await cdp.send('Extensions.loadUnpacked',{path:testExtension});
const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
await worker.evaluate(()=>chrome.storage.local.set({token:'b'.repeat(64)}));
const page = context.pages()[0]; await page.goto('http://127.0.0.1:38478/');
const timer = ms=>new Promise(r=>setTimeout(r,ms));
const results=[]; let counter=0; let lastJob=0;
async function popup() {
  await page.bringToFront();
  let targets = await cdp.send('Target.getTargets',{filter:[{}]});
  const tab=targets.targetInfos.find(t=>t.type==='tab' && t.url===page.url());
  await cdp.send('Extensions.triggerAction',{id,targetId:tab.targetId}); await timer(300);
  targets=await cdp.send('Target.getTargets',{filter:[{}]});
  const target=targets.targetInfos.find(t=>t.type==='page' && t.url===`chrome-extension://${id}/popup.html`);
  assert.ok(target,'Chrome opened the extension popup');
  const {sessionId}=await cdp.send('Target.attachToTarget',{targetId:target.targetId,flatten:false});
  async function send(method,params) {
    const requestID=++counter;
    const response=new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{cdp.off('Target.receivedMessageFromTarget',handler);reject(new Error('popup RPC timed out'));},6000);
      const handler=e=>{if(e.sessionId!==sessionId)return;const r=JSON.parse(e.message);if(r.id===requestID){clearTimeout(timeout);cdp.off('Target.receivedMessageFromTarget',handler);r.error?reject(new Error(r.error.message)):resolve(r.result);}};
      cdp.on('Target.receivedMessageFromTarget',handler);
    });
    await cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id:requestID,method,params})}); return response;
  }
  const evaluate=async(expression)=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.text);return r.result?.value;};
  await evaluate('document.body.innerText');
  return {send,evaluate};
}
async function finishJob() {
  let job;
  for(let i=0;i<250;i++) { await timer(200); job=await worker.evaluate(async()=> (await chrome.storage.session.get('job')).job); if(job && !job.busy && job.at > lastJob) { assert.equal(job.error,undefined,job.message); lastJob=job.at; return job; } }
  throw new Error('Capture timed out: '+JSON.stringify(job));
}
try {
  let p=await popup();
  const screenshot=await p.send('Page.captureScreenshot',{format:'png'}); await writeFile(path.join(folder,'popup.png'),Buffer.from(screenshot.data,'base64'));
  await p.evaluate('document.querySelector("[data-mode=viewport]").click()'); results.push({test:'当前画面',...await finishJob()});
  p=await popup();
  await p.evaluate('document.querySelector("[data-mode=full]").click()').catch(e=>{if(!/closed|timed out|No target/.test(e.message))throw e;});
  results.push({test:'整页截图',...await finishJob()});
  assert.equal(await page.evaluate(()=>scrollY),0,'scroll restored');
  p=await popup();
  await p.evaluate('document.querySelector("[data-mode=region]").click()').catch(e=>{if(!/closed|timed out|No target/.test(e.message))throw e;});
  await page.waitForSelector('[data-pagekeep-overlay]');
  await page.mouse.move(80,180); await page.mouse.down(); await page.mouse.move(790,470,{steps:12}); await page.mouse.up();
  results.push({test:'局部截图',...await finishJob()});
  p=await popup(); await p.evaluate('document.querySelector("[data-mode=archive]").click()'); results.push({test:'MHTML 存档',...await finishJob()});
  p=await popup();
  results.push({resourcePermission:await p.evaluate('chrome.permissions.contains({origins:["http://127.0.0.1:38478/*"]})')});
  await p.evaluate('document.querySelector("[data-mode=resources]").click()'); results.push({test:'前端资源',...await finishJob()});
  const library=await context.newPage(); await library.goto('http://127.0.0.1:38477/#token='+'b'.repeat(64));
  await library.getByRole('heading',{name:/Still \/ (交互测试页|我的交互参考)/}).waitFor();
  await library.screenshot({path:path.join(folder,'library.png'),fullPage:true});
  await library.getByRole('button',{name:/查看 Still \/ (交互测试页|我的交互参考)/}).click();
  await library.getByLabel('名称',{exact:true}).fill('Still / 我的交互参考');
  await library.getByLabel('标签',{exact:true}).fill('滚动动效，排版');
  await library.getByLabel('喜欢哪里',{exact:true}).fill('测试：首屏排版和滚动层次。');
  await library.getByRole('button',{name:'保存备注',exact:true}).click();
  await library.getByText('已保存。',{exact:true}).waitFor();
  await library.screenshot({path:path.join(folder,'detail.png')});
  await library.getByRole('button',{name:'关闭收藏详情'}).click();
  await library.getByRole('searchbox').fill('不存在的关键词'); await library.getByRole('heading',{name:'这里还没有匹配的收藏'}).waitFor();
  await library.getByRole('searchbox').fill('滚动动效'); await library.getByRole('heading',{name:'Still / 我的交互参考',exact:true}).waitFor();
  results.push({test:'收藏页筛选、备注编辑与标签检索',ok:true});
  const headers={Authorization:'Bearer '+'b'.repeat(64)};
  const items=await (await fetch('http://127.0.0.1:38477/api/items',{headers})).json();
  const item=items.find(i=>i.url===page.url());
  assert.ok(item.assets.some(a=>a.kind==='archive')); assert.ok(item.assets.filter(a=>a.kind==='screenshot').length>=3);
  const manifest=item.assets.findLast(a=>a.kind==='manifest');
  const manifestJSON=await (await fetch(`http://127.0.0.1:38477/media/${item.id}/${manifest.id}`,{headers})).json();
  assert.ok(manifestJSON.saved>=3,JSON.stringify(manifestJSON));
  const archive=item.assets.find(a=>a.kind==='archive'); const archiveBytes=await (await fetch(`http://127.0.0.1:38477/media/${item.id}/${archive.id}`,{headers})).arrayBuffer();
  const localArchive=path.join(folder,'replay.mhtml');await writeFile(localArchive,Buffer.from(archiveBytes));
  const replay=await context.newPage();await replay.goto(pathToFileURL(localArchive).href);await replay.getByRole('heading',{name:'Make space for good things.'}).waitFor();
  await replay.screenshot({path:path.join(folder,'archive-replay.png')});results.push({test:'MHTML 从本机重新打开',ok:true});
  await writeFile(path.join(folder,'browser-results.json'),JSON.stringify(results,null,2));
  console.log(JSON.stringify(results,null,2));
} catch(error) { await writeFile(path.join(folder,'browser-results.json'),JSON.stringify({results,error:error.stack},null,2)); console.error(error); process.exitCode=1; }
finally { await context.close(); }
