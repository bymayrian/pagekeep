import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { OBSConnector } from '../companion/obs-launch.mjs';
import { obsError } from '../companion/obs.mjs';
import { createApp } from '../companion/server.mjs';

const unavailable = () => obsError('OBS_UNAVAILABLE', 'Fixture unavailable');

test('OBS 延迟启动时后台打开并重试；并发连接合并，已连接不再打开', async () => {
  let time = 0; let ready = false; let calls = 0; const launches = [];
  const client = { async connect() { calls++; if (!ready && time < 1000) throw unavailable(); ready = true; } };
  const connector = new OBSConnector(client, { now: () => time, sleep: async ms => { time += ms; }, launcher: async options => { launches.push(options); } });
  const results = await Promise.all([connector.connect(), connector.connect(), connector.connect()]);
  assert.deepEqual(results, [{connected:true},{connected:true},{connected:true}]);
  assert.equal(launches.length,1); assert.equal(launches[0].background,true); assert.ok(time >= 1000); assert.ok(calls > 1);
  await connector.connect(); assert.equal(launches.length,1);
});

test('OBS 缺少密码或密码错误立即返回，不启动、不继续重试', async () => {
  for (const code of ['OBS_AUTH_REQUIRED','OBS_AUTH_FAILED']) {
    let attempts = 0; let launches = 0;
    const connector = new OBSConnector({ async connect() { attempts++; throw obsError(code,'Fixture auth',409); } }, { launcher: async () => { launches++; }, sleep: async () => assert.fail('认证失败不应等待重试') });
    await assert.rejects(connector.connect(),{code}); assert.equal(attempts,1); assert.equal(launches,0);
  }
  let attempts = 0; let launches = 0;
  const afterLaunch = new OBSConnector({ async connect() { if (++attempts === 1) throw unavailable(); throw obsError('OBS_AUTH_REQUIRED','Fixture auth',409); } }, { launcher: async () => { launches++; }, sleep: async () => assert.fail('认证失败不应等待重试') });
  await assert.rejects(afterLaunch.connect(),{code:'OBS_AUTH_REQUIRED'}); assert.equal(attempts,2); assert.equal(launches,1);
});

test('OBS 持续不可用在预算内结束，启动失败不会假报已连接', async () => {
  let time = 0; let launches = 0;
  const connector = new OBSConnector({ async connect() { throw unavailable(); } }, { timeoutMs:1200, now:()=>time, sleep:async ms=>{time+=ms;}, launcher:async()=>{launches++;} });
  await assert.rejects(connector.connect(),{code:'OBS_UNAVAILABLE'}); assert.equal(time,1200); assert.equal(launches,1);
  const failed = new OBSConnector({ async connect() { throw unavailable(); } }, { launcher:async()=>{throw new Error('Fixture open failure');} });
  await assert.rejects(failed.connect(),{code:'OBS_LAUNCH_FAILED'});
});

test('OBS 连接接口只连接且保留鉴权；显式打开等待完成并报告失败', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(),'pagekeep-obs-connect-')); const token = 'e'.repeat(64);
  let connects = 0; let launchOptions; let releaseLaunch;
  const client = { async connect() { connects++; }, close() {}, async call() { assert.fail('连接接口不能发出录制或配置请求'); } };
  const launcher = async options => { launchOptions=options; await new Promise((_,reject)=>{releaseLaunch=()=>reject(obsError('OBS_LAUNCH_FAILED','Fixture open failed'));}); };
  const app = await createApp({root:path.join(root,'library'),stateDir:path.join(root,'state'),token,obsClient:client,obsLauncher:launcher});
  await new Promise((resolve,reject)=>{app.server.once('error',reject);app.server.listen(0,'127.0.0.1',resolve);});
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));await rm(root,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${app.server.address().port}`; const headers={Authorization:`Bearer ${token}`};
  assert.equal((await fetch(base+'/api/obs/connect',{method:'POST'})).status,401);
  assert.equal((await fetch(base+'/api/obs/connect',{method:'POST',headers:{...headers,Origin:'https://evil.example'}})).status,403);
  assert.equal(connects,0);
  const connected=await fetch(base+'/api/obs/connect',{method:'POST',headers}); assert.equal(connected.status,200); assert.deepEqual(await connected.json(),{connected:true});
  assert.equal(connects,1); assert.equal(launchOptions,undefined); assert.equal(app.recorder.session,null);
  let responded=false; const opening=fetch(base+'/api/obs/open',{method:'POST',headers}).then(response=>{responded=true;return response;});
  while (!releaseLaunch) await new Promise(resolve=>setImmediate(resolve));
  assert.equal(responded,false); assert.equal(launchOptions.background,false); releaseLaunch();
  const failure=await opening; assert.equal(failure.status,503); assert.equal((await failure.json()).code,'OBS_LAUNCH_FAILED');
  client.connect=async()=>{throw obsError('OBS_AUTH_FAILED','Fixture bad password',409);};
  const auth=await fetch(base+'/api/obs/connect',{method:'POST',headers}); assert.equal(auth.status,409); assert.equal((await auth.json()).code,'OBS_AUTH_FAILED');
});
