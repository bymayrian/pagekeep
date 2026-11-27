import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { OBSClient } from '../companion/obs.mjs';

// A small RFC 6455 fixture tests the native WebSocket transport, not Recorder's mock.
function frame(value) {
  const payload = Buffer.from(JSON.stringify(value));
  const header = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255]);
  return Buffer.concat([header, payload]);
}

test('OBS WebSocket 密码握手、并行响应配对、事件和断线处理', async t => {
  const server = http.createServer(); const sockets = new Set(); const pending = []; let identified;
  const ready = new Promise(resolve => { identified = resolve; });
  server.on('upgrade', (request, socket) => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket));
    const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.write(frame({ op: 0, d: { rpcVersion: 1, authentication: { salt: 'salt', challenge: 'challenge' } } }));
    let buffer = Buffer.alloc(0);
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        let length = buffer[1] & 127; let offset = 2;
        if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
        if (length === 127) throw new Error('Fixture frame too large');
        if (buffer.length < offset + 4 + length) return;
        const opcode = buffer[0] & 15; const mask = buffer.subarray(offset, offset + 4);
        const data = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
        buffer = buffer.subarray(offset + 4 + length);
        if (opcode === 8) { socket.end(Buffer.from([0x88, 0])); return; }
        for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
        const message = JSON.parse(data);
        if (message.op === 1) {
          identified(message.d);
          socket.write(frame({ op: 2, d: { negotiatedRpcVersion: 1 } }));
        } else if (message.op === 6) {
          if (message.d.requestType === 'Disconnect') { socket.destroy(); return; }
          if (message.d.requestType === 'GetReplayBufferStatus') {
            socket.write(frame({op:7,d:{requestId:message.d.requestId,requestStatus:{result:false,code:604,comment:'可选输出未创建'}}}));continue;
          }
          pending.push(message.d);
          if (pending.length === 2) {
            for (const request of pending.reverse()) socket.write(frame({ op: 7, d: { requestId: request.requestId, requestStatus: { result: true, code: 100 }, responseData: { name: request.requestType } } }));
            socket.write(frame({ op: 5, d: { eventType: 'RecordStateChanged', eventData: { outputActive: true } } }));
          }
        }
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const client = new OBSClient({ obsPort: server.address().port, obsPassword: 'fixture-password' });
  t.after(() => { client.close(); for (const socket of sockets) socket.destroy(); server.close(); });
  const event = new Promise(resolve => { client.onEvent = resolve; });
  const responses = await Promise.all([client.call('First'), client.call('Second')]);
  assert.deepEqual(responses, [{ name: 'First' }, { name: 'Second' }]);
  const identify = await ready;
  const secret = createHash('sha256').update('fixture-passwordsalt').digest('base64');
  assert.equal(identify.authentication, createHash('sha256').update(secret + 'challenge').digest('base64'));
  assert.equal(identify.eventSubscriptions, 64);
  assert.equal((await event).eventType, 'RecordStateChanged');
  await assert.rejects(client.call('GetReplayBufferStatus'),{code:'OBS_REQUEST_FAILED',requestType:'GetReplayBufferStatus',requestStatusCode:604});
  await assert.rejects(() => client.call('Disconnect'), /断开/);
  assert.equal(client.pending.size, 0);
});

test('OBS 握手区分未填写密码和认证失败的机器可读错误', async t => {
  const server = http.createServer(); const sockets = new Set();
  server.on('upgrade',(request,socket)=>{
    sockets.add(socket); socket.on('close',()=>sockets.delete(socket));
    const accept=createHash('sha1').update(request.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.write(frame({op:0,d:{rpcVersion:1,authentication:{salt:'salt',challenge:'challenge'}}}));
    socket.once('data',chunk=>socket.end((chunk[0]&15)===8 ? Buffer.from([0x88,0]) : Buffer.from([0x88,2,0x0f,0xa9])));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const missing=new OBSClient({obsPort:server.address().port,obsPassword:''});
  const wrong=new OBSClient({obsPort:server.address().port,obsPassword:'wrong-fixture-password'});
  t.after(()=>{missing.close();wrong.close();for(const socket of sockets)socket.destroy();server.close();});
  await assert.rejects(missing.connect(),{code:'OBS_AUTH_REQUIRED',status:409});
  await assert.rejects(wrong.connect(),{code:'OBS_AUTH_FAILED',status:409});
  assert.equal(missing.ready,false);assert.equal(wrong.ready,false);
});
