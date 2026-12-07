import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, stat, lstat, symlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../companion/store.mjs';
import { Recorder } from '../companion/obs.mjs';
import { createApp } from '../companion/server.mjs';

class MockOBS {
  constructor() { this.active = false; this.directory = '/original-recordings'; this.calls = []; this.video = { baseWidth:1920,baseHeight:1080,outputWidth:1280,outputHeight:720,fpsNumerator:30,fpsDenominator:1 }; this.parameters = { 'Output/Mode':'Simple','SimpleOutput/RecQuality':'Stream','SimpleOutput/RecFormat2':'hybrid_mov','SimpleOutput/FilePath':'/original-recordings','AdvOut/RecFilePath':'/advanced-recordings' }; }
  close() {}
  async call(type, data = {}) {
    this.calls.push({ type, data });
    if (type === this.fail) throw new Error('模拟 OBS 错误');
    if (type === 'GetRecordStatus') return { outputActive:this.active, outputDuration:0 };
    if (['GetStreamStatus','GetReplayBufferStatus','GetVirtualCamStatus'].includes(type)) return { outputActive:false };
    if (type === 'GetVideoSettings') return { ...this.video };
    if (type === 'SetVideoSettings') { Object.assign(this.video,data); return {}; }
    if (type === 'GetRecordDirectory') return { recordDirectory:this.directory };
    if (type === 'SetRecordDirectory') { this.directory=data.recordDirectory; this.parameters['SimpleOutput/FilePath']=data.recordDirectory; this.parameters['AdvOut/RecFilePath']=data.recordDirectory; return {}; }
    if (type === 'GetProfileList') return { currentProfileName:'测试配置' };
    if (type === 'GetProfileParameter') return { parameterValue: this.parameters[data.parameterCategory+'/'+data.parameterName] };
    if (type === 'SetProfileParameter') { this.parameters[data.parameterCategory+'/'+data.parameterName]=data.parameterValue; if (data.parameterCategory==='SimpleOutput' && data.parameterName==='FilePath') this.directory=data.parameterValue; return {}; }
    if (type === 'StartRecord') { this.active=true; if (this.lostStart) throw new Error('响应丢失'); return {}; }
    if (type === 'StopRecord') { this.active=false; const outputPath=path.join(this.directory,'video.mp4'); await writeFile(outputPath,Buffer.from('recorded-video-fixture')); return { outputPath }; }
    if (type === 'GetCurrentProgramScene') return { currentProgramSceneName:'测试场景' };
    if (type === 'GetVersion') return { obsVersion:'32.0.4',availableRequests:['SetRecordDirectory'] };
    return {};
  }
}
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(),'pagekeep-test-')); const library = new Library(path.join(root,'library')); const obs = new MockOBS();
  const item = await library.upsert({url:'https://example.com/design',title:'收藏测试'}); const recorder = new Recorder(obs,library,path.join(root,'state')); await recorder.init();
  return {root,library,obs,item,recorder};
}
test('同一页面归为一条收藏，并发上传不丢素材；文件名不能穿越目录',async()=>{
  const {library,item}=await fixture();
  const again=await library.upsert({url:item.url,title:'新标题'}); assert.equal(again.id,item.id);
  assert.equal(again.title,'收藏测试');
  const renamed=await library.upsert({url:item.url,title:'  我的动效参考  ',titleEdited:true}); assert.equal(renamed.title,'我的动效参考');
  assert.equal((await library.upsert({url:item.url,title:'网页默认标题'})).title,'我的动效参考');
  assert.equal((await library.upsert({url:item.url,title:'  ',titleEdited:true})).title,'我的动效参考');
  assert.equal((await library.lookup(item.url)).title,'我的动效参考');
  assert.equal(await library.lookup('https://example.com/missing'),null);
  assert.equal((await library.upsert({url:'https://fallback.example/',title:'  ',titleEdited:true})).title,'fallback.example');
  const assets=await Promise.all([library.addBuffer(item.id,Buffer.from('a'),{name:'../../outside.html'}),library.addBuffer(item.id,Buffer.from('b'),{name:'other.png',kind:'screenshot'})]);
  assert.equal((await library.get(item.id)).assets.length,2);
  assert.ok(!assets[0].file.includes('/'));
  await assert.rejects(()=>library.get('../outside'));
});
test('不会停止用户自行启动的 OBS 录制',async()=>{
  const {obs,recorder,item}=await fixture(); obs.active=true;
  await assert.rejects(()=>recorder.start(item.id,true),/结束当前/);
  await assert.rejects(()=>recorder.stop(),/没有由留页/);
  assert.equal(obs.calls.some(c=>c.type==='StopRecord'),false);
});
test('未提供回放缓存或虚拟摄像头时，正常录制和画质配置仍可用',async t=>{
  const {root,library,obs,recorder,item}=await fixture();t.after(()=>rm(root,{recursive:true,force:true}));
  const call=obs.call.bind(obs);
  obs.call=async(type,data)=>{
    if(['GetReplayBufferStatus','GetVirtualCamStatus'].includes(type)) throw Object.assign(new Error('可选输出未创建'),{code:'OBS_REQUEST_FAILED',requestType:type,requestStatusCode:604});
    return call(type,data);
  };
  await recorder.quality();await recorder.quality(true);
  await recorder.start(item.id,true);assert.equal(obs.active,true);
  await recorder.stop();assert.equal(obs.active,false);assert.equal((await library.get(item.id)).assets.length,1);
});
test('实际活动输出、未知输出错误或断线仍阻止开始录制和修改画质',async t=>{
  const cases=[
    ...['GetStreamStatus','GetReplayBufferStatus','GetVirtualCamStatus'].map(type=>({type,active:true})),
    {type:'GetReplayBufferStatus',error:Object.assign(new Error('未知输出错误'),{requestType:'GetReplayBufferStatus',requestStatusCode:702})},
    {type:'GetReplayBufferStatus',error:Object.assign(new Error('输出被禁用'),{requestType:'GetReplayBufferStatus',requestStatusCode:504})},
    {type:'GetReplayBufferStatus',error:Object.assign(new Error('连接中断'),{code:'OBS_UNAVAILABLE',requestType:'GetReplayBufferStatus'})},
    {type:'GetReplayBufferStatus',error:new Error('Replay buffer is not available.')},
    {type:'GetReplayBufferStatus',error:Object.assign(new Error('错误请求归属'),{requestType:'GetStreamStatus',requestStatusCode:604})},
    {type:'GetStreamStatus',error:Object.assign(new Error('流状态无效'),{requestType:'GetStreamStatus',requestStatusCode:604})}
  ];
  for(const entry of cases){
    const {root,obs,recorder,item}=await fixture();t.after(()=>rm(root,{recursive:true,force:true}));
    const call=obs.call.bind(obs);
    obs.call=async(type,data)=>{if(type===entry.type){if(entry.error)throw entry.error;return {outputActive:true};}return call(type,data);};
    await assert.rejects(recorder.start(item.id,true),entry.error ? error=>error===entry.error : /请先结束输出/);
    await assert.rejects(recorder.quality(),entry.error ? error=>error===entry.error : /请先结束输出/);
    assert.equal(obs.calls.some(c=>c.type==='StartRecord'||c.type.startsWith('Set')),false);assert.equal(recorder.session,null);
  }
});
test('状态查询排队期间录制已启动时，重读状态且不提前归档或清除会话',async t=>{
  const {root,library,obs,recorder,item}=await fixture();t.after(()=>rm(root,{recursive:true,force:true}));
  let entered;const startEntered=new Promise(resolve=>{entered=resolve;});let release;const startGate=new Promise(resolve=>{release=resolve;});
  const call=obs.call.bind(obs);
  obs.call=async(type,data)=>{if(type==='StartRecord'){entered();await startGate;}return call(type,data);};
  const starting=recorder.start(item.id,true);await startEntered;assert.equal(recorder.session.phase,'starting');
  await writeFile(path.join(recorder.session.directory,'in-progress.mp4'),'partial-recording');
  let queued;const statusQueued=new Promise(resolve=>{queued=resolve;});const serial=recorder.serial.bind(recorder);
  recorder.serial=fn=>{const result=serial(fn);queued();return result;};
  const reading=recorder.status();await statusQueued;release();await starting;
  const status=await reading;assert.equal(status.record.outputActive,true);assert.equal(status.session.itemID,item.id);assert.equal(status.session.phase,'recording');
  assert.equal((await library.get(item.id)).assets.length,0);assert.equal(recorder.session.itemID,item.id);assert.equal(obs.active,true);
  await recorder.stop();
});
test('开始、停止、注册录像和恢复原目录；重复停止事件幂等',async()=>{
  const {library,obs,recorder,item}=await fixture();
  await assert.rejects(()=>recorder.start(item.id,false),/预览/);
  const session=await recorder.start(item.id,true); assert.ok(obs.active); assert.notEqual(obs.directory,'/original-recordings');
  const asset=await recorder.stop(); assert.equal(asset.kind,'video'); assert.equal(obs.directory,'/original-recordings'); assert.equal(recorder.session,null);
  assert.equal(obs.parameters['AdvOut/RecFilePath'],'/advanced-recordings');
  await recorder.finish(path.join(session.directory,'video.mp4')); assert.equal((await library.get(item.id)).assets.length,1);
});
test('OBS 接受请求但仍在启动／收尾时，不提前报告录制成功或归档',async()=>{
  const {library,obs,recorder,item}=await fixture(); const originalCall=obs.call.bind(obs);
  let finishing=false;
  obs.call=async(type,data)=>{
    if(type==='StartRecord') { setTimeout(()=>{obs.active=true;},60); return {}; }
    if(type==='StopRecord') {
      finishing=true;
      setTimeout(async()=>{await writeFile(path.join(obs.directory,'delayed.mp4'),Buffer.from('complete-recording'));obs.active=false;finishing=false;},60);
      return {outputPath:path.join(obs.directory,'delayed.mp4')};
    }
    if(type==='SetProfileParameter' && finishing) throw new Error('录制尚未结束，不可恢复目录');
    return originalCall(type,data);
  };
  await recorder.start(item.id,true); assert.equal(obs.active,true);
  await recorder.stop(); assert.equal(finishing,false); assert.equal((await library.get(item.id)).assets.length,1);
});
test('开始请求失败会恢复目录；响应丢失但已经录制时保留会话',async()=>{
  const a=await fixture(); a.obs.fail='StartRecord'; await assert.rejects(()=>a.recorder.start(a.item.id,true)); assert.equal(a.recorder.session,null); assert.equal(a.obs.directory,'/original-recordings');
  const b=await fixture(); b.obs.lostStart=true; await assert.rejects(()=>b.recorder.start(b.item.id,true)); assert.ok(b.recorder.session); assert.ok(b.obs.active); await b.recorder.stop();
});
test('助手重启后可恢复本次会话，已在 OBS 停止的录像可重新归档',async()=>{
  const {library,obs,recorder,item,root}=await fixture(); await recorder.start(item.id,true);
  await obs.call('StopRecord');
  const recovered=new Recorder(obs,library,path.join(root,'state')); await recovered.init(); await recovered.status();
  assert.equal(recovered.session,null); assert.equal((await library.get(item.id)).assets.length,1); assert.equal(obs.directory,'/original-recordings');
});
test('画质预设可恢复尺寸、帧率、输出质量与格式',async()=>{
  const {obs,recorder}=await fixture(); const original=structuredClone(obs.video);
  await recorder.quality(); assert.equal(obs.video.outputHeight,1080); assert.equal(obs.video.fpsNumerator,60); assert.equal(obs.parameters['SimpleOutput/RecQuality'],'HQ');
  await assert.rejects(()=>recorder.quality(),/原配置/);
  await recorder.quality(true); assert.deepEqual(obs.video,original); assert.equal(obs.parameters['SimpleOutput/RecFormat2'],'hybrid_mov');
});
test('本地 API 拒绝未配对和网页跨域请求；下载代码不以内联 HTML 执行；视频支持 Range',async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'pagekeep-api-')); const token='a'.repeat(64);
  const app=await createApp({root:path.join(root,'library'),stateDir:path.join(root,'state'),token,obsClient:new MockOBS()});
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r)); t.after(()=>app.server.close());
  const base=`http://127.0.0.1:${app.server.address().port}`; const headers={Authorization:`Bearer ${token}`};
  assert.equal((await fetch(base+'/api/items')).status,401);
  assert.equal((await fetch(base+'/api/items',{headers:{...headers,Origin:'https://evil.example'}})).status,403);
  const item=await (await fetch(base+'/api/items',{method:'POST',headers,body:JSON.stringify({url:'https://example.com',title:'<script>unsafe</script>'})})).json();
  const lookup=base+'/api/items/lookup?url='+encodeURIComponent(item.url);
  assert.equal((await fetch(lookup)).status,401);
  assert.deepEqual(await (await fetch(lookup,{headers})).json(),item);
  assert.equal(await (await fetch(base+'/api/items/lookup?url='+encodeURIComponent('https://example.com/missing'),{headers})).json(),null);
  assert.equal((await fetch(base+'/api/items/lookup?url='+encodeURIComponent('file:///tmp/example'),{headers})).status,400);
  const asset=await (await fetch(base+`/api/items/${item.id}/assets?name=index.html&kind=resource`,{method:'POST',headers,body:'<script>alert(1)</script>'})).json();
  const download=await fetch(base+`/media/${item.id}/${asset.id}`,{headers}); assert.equal(download.headers.get('content-type'),'application/octet-stream'); assert.match(download.headers.get('content-disposition'),/^attachment/);
  const video=await app.library.addBuffer(item.id,Buffer.from('0123456789'),{name:'sample.mp4',kind:'video'});
  const partial=await fetch(base+`/media/${item.id}/${video.id}`,{headers:{...headers,Range:'bytes=2-5'}}); assert.equal(partial.status,206); assert.equal(await partial.text(),'2345');
  assert.equal((await fetch(base+`/media/${item.id}/${video.id}`,{headers:{...headers,Range:'bytes=30-40'}})).status,416);
  assert.equal((await stat(path.join(root,'state/config.json'))).mode&0o777,0o600);
});

test('整条删除移除元数据和全部素材，与写入串行；相邻收藏和链接目标保持不变',async t=>{
  const {root,library,item}=await fixture(); t.after(()=>rm(root,{recursive:true,force:true}));
  const neighbor=await library.upsert({url:'https://example.com/keep'});
  const neighborAsset=await library.addBuffer(neighbor.id,Buffer.from('keep'),{name:'keep.png',kind:'screenshot'});
  const nested=path.join(library.dir(item.id),'录像-测试'); await mkdir(nested);
  await writeFile(path.join(nested,'video.mp4'),'video');
  const outside=path.join(root,'outside'); await mkdir(outside); await writeFile(path.join(outside,'keep.txt'),'outside-safe');
  await symlink(outside,path.join(library.dir(item.id),'external-directory'));
  await symlink(path.join(outside,'keep.txt'),path.join(nested,'external-file'));
  const pendingWrite=library.addBuffer(item.id,Buffer.from('pending'),{name:'pending.html'});
  const deletion=library.remove(item.id); const lateWrite=library.addBuffer(item.id,Buffer.from('late'),{name:'late.png'});
  const lateWriteCheck=assert.rejects(lateWrite,{status:404});
  await pendingWrite; assert.deepEqual(await deletion,{ok:true}); await lateWriteCheck;
  await assert.rejects(lstat(library.dir(item.id)),{code:'ENOENT'});
  assert.equal(await readFile(path.join(outside,'keep.txt'),'utf8'),'outside-safe');
  assert.equal(await readFile(path.join(library.dir(neighbor.id),neighborAsset.file),'utf8'),'keep');
  assert.equal((await library.get(neighbor.id)).id,neighbor.id);
  await assert.rejects(library.remove(item.id),{status:404});
  await assert.rejects(library.remove('../outside'));
  const linkedID='f'.repeat(20); await symlink(outside,path.join(library.root,linkedID));
  await assert.rejects(library.remove(linkedID),{status:409});
  const linkedRoot=path.join(root,'linked-library'); await symlink(library.root,linkedRoot);
  await assert.rejects(new Library(linkedRoot).remove(neighbor.id),{status:409});
  assert.equal(await readFile(path.join(outside,'keep.txt'),'utf8'),'outside-safe');
  assert.ok(await stat(path.join(library.dir(neighbor.id),'收藏信息.json')));
});

test('删除 API 保留鉴权；与 OBS 启动及收尾共用队列，录制中返回409',async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'pagekeep-delete-api-')); const token='d'.repeat(64); const obs=new MockOBS();
  const app=await createApp({root:path.join(root,'library'),stateDir:path.join(root,'state'),token,obsClient:obs});
  await new Promise((resolve,reject)=>{app.server.once('error',reject);app.server.listen(0,'127.0.0.1',resolve);});
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));await rm(root,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${app.server.address().port}`; const headers={Authorization:`Bearer ${token}`};
  const item=await app.library.upsert({url:'https://example.com/recording'}); const route=base+`/api/items/${item.id}`;
  assert.equal((await fetch(route,{method:'DELETE'})).status,401);
  assert.equal((await fetch(route,{method:'DELETE',headers:{...headers,Origin:'https://evil.example'}})).status,403);
  assert.ok(await stat(path.join(app.library.dir(item.id),'收藏信息.json')));
  const preflight=await fetch(route,{method:'OPTIONS',headers:{Origin:'chrome-extension://'+'a'.repeat(32),'Access-Control-Request-Method':'DELETE'}});
  assert.equal(preflight.status,204); assert.match(preflight.headers.get('access-control-allow-methods'),/\bDELETE\b/);
  const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
  const startEntered=deferred(); const releaseStart=deferred(); const stopEntered=deferred(); const releaseStop=deferred();
  const originalCall=obs.call.bind(obs); let holdStart=true;
  obs.call=async(type,data)=>{
    if(type==='GetVideoSettings' && holdStart){holdStart=false;startEntered.resolve();await releaseStart.promise;}
    if(type==='StopRecord'){stopEntered.resolve();await releaseStop.promise;}
    return originalCall(type,data);
  };
  const serial=app.recorder.serial.bind(app.recorder); let nextQueued;
  app.recorder.serial=fn=>{const result=serial(fn);nextQueued?.resolve();nextQueued=null;return result;};
  const starting=app.recorder.start(item.id,true); await startEntered.promise;
  assert.equal(app.recorder.session,null); // The starting operation has not created its session yet.
  const deleteQueued=deferred(); nextQueued=deleteQueued;
  const duringStart=fetch(route,{method:'DELETE',headers}); await deleteQueued.promise;
  assert.ok(await stat(path.join(app.library.dir(item.id),'收藏信息.json')));
  releaseStart.resolve(); await starting;
  assert.equal((await duringStart).status,409);
  assert.equal((await fetch(route,{method:'DELETE',headers})).status,409);
  const stopping=app.recorder.stop(); await stopEntered.promise;
  const finishDeleteQueued=deferred(); nextQueued=finishDeleteQueued;
  const duringFinish=fetch(route,{method:'DELETE',headers}); await finishDeleteQueued.promise;
  assert.ok(await stat(path.join(app.library.dir(item.id),'收藏信息.json')));
  releaseStop.resolve(); const video=await stopping; assert.equal(video.kind,'video');
  const deleted=await duringFinish; assert.equal(deleted.status,200); assert.deepEqual(await deleted.json(),{ok:true});
  await assert.rejects(lstat(app.library.dir(item.id)),{code:'ENOENT'});
  assert.equal((await fetch(route,{method:'DELETE',headers})).status,404);
});

test('单份素材删除仅移除目标文件并更新收藏信息，保留同条收藏下其他素材', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pagekeep-asset-del-')); const token = 'e'.repeat(64);
  const app = await createApp({ root: path.join(root, 'library'), stateDir: path.join(root, 'state'), token });
  await new Promise((resolve, reject) => { app.server.once('error', reject); app.server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => { await new Promise(resolve => app.server.close(resolve)); await rm(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${app.server.address().port}`; const headers = { Authorization: `Bearer ${token}` };
  const item = await app.library.upsert({ url: 'https://example.com/multi' });
  const a1 = await app.library.addBuffer(item.id, Buffer.from('video-bad'), { name: 'bad.mp4', kind: 'video' });
  const a2 = await app.library.addBuffer(item.id, Buffer.from('shot-keep'), { name: 'keep.png', kind: 'screenshot' });
  assert.equal((await fetch(`${base}/api/items/${item.id}/assets/${a1.id}`, { method: 'DELETE' })).status, 401);
  const res = await fetch(`${base}/api/items/${item.id}/assets/${a1.id}`, { method: 'DELETE', headers });
  assert.equal(res.status, 200);
  const updated = await res.json();
  assert.equal(updated.assets.length, 1);
  assert.equal(updated.assets[0].id, a2.id);
  await assert.rejects(lstat(path.join(app.library.dir(item.id), a1.file)), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(app.library.dir(item.id), a2.file), 'utf8'), 'shot-keep');
});
