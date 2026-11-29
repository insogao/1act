import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { ChromeExtensionBridge } from "../src/chrome-extension-bridge.mjs";
import net from "node:net";

function clientFrame(text, { opcode = 1, fin = true } = {}) {
  const payload = Buffer.from(text);
  const header = Buffer.alloc(payload.length < 126 ? 6 : 8);
  header[0] = (fin ? 0x80 : 0) | opcode;
  if (payload.length < 126) header[1] = 0x80 | payload.length;
  else { header[1] = 0xfe; header.writeUInt16BE(payload.length, 2); }
  // A zero mask is a valid client mask; keep the framing test deterministic.
  return Buffer.concat([header, payload]);
}

test("an open socket is not a ready browser extension until its hello arrives", async () => {
  const bridge = new ChromeExtensionBridge({ port: 0, watch: false });
  bridge.start();
  await once(bridge.server, "listening");
  const ws = new WebSocket(bridge.bridgeUrl);
  await once(ws, "open");
  try {
    assert.equal(bridge.isConnected, false, "TCP/WebSocket connectivity must not mark setup complete");
    const hello = new Promise(resolve => bridge.onEvent((event) => event === "hello" && resolve()));
    ws.send(JSON.stringify({ event: "hello", data: { extensionId: "test-extension", version: "1.0.0" } }));
    await hello;
    assert.equal(bridge.isConnected, true);
  } finally {
    ws.close();
    bridge.close();
  }
});

test("large screenshot replies survive WebSocket continuation frames", async () => {
  const bridge = new ChromeExtensionBridge({ port: 0, watch: false });
  bridge.start();
  await once(bridge.server, "listening");
  const socket = net.createConnection(bridge.port, "127.0.0.1");
  await once(socket, "connect");
  socket.write("GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n");
  await once(socket, "data");
  try {
    const hello = new Promise(resolve => bridge.onEvent(event => event === "hello" && resolve()));
    socket.write(clientFrame(JSON.stringify({ event: "hello", data: { extensionId: "test", version: "1" } })));
    await hello;
    const expected = "image-data".repeat(12000);
    const reply = JSON.stringify({ id: 1, result: { data: expected, format: "png" } });
    const response = bridge.call("captureScreenshot", {}, { timeoutMs: 300 });
    socket.write(clientFrame(reply.slice(0, 16000), { fin: false }));
    for (let offset = 16000; offset < reply.length; offset += 16000) {
      socket.write(clientFrame(reply.slice(offset, offset + 16000), { opcode: 0, fin: offset + 16000 >= reply.length }));
    }
    assert.deepEqual(await response, { data: expected, format: "png" });
  } finally { socket.destroy(); bridge.close(); }
});

test('setup status and background details action use extension RPC with no web-origin mutation',async()=>{
 const bridge=new ChromeExtensionBridge({port:0,watch:false});bridge.start();await once(bridge.server,'listening');
 const calls=[];bridge.extensionInfo={extensionId:'test'};bridge.clientSocket={destroyed:false,destroy(){}};
 bridge.call=async method=>{calls.push(method);return method==='userScriptsStatus'?{available:true,toggleEnabled:true,chromeVersion:'158',hint:null}:{tabId:12};};
 const base=`http://127.0.0.1:${bridge.port}`;
 try{
 const status=await (await fetch(base)).json();assert.equal(status.userScripts.available,true);
 assert.equal((await fetch(base+'/user-scripts/setup',{method:'POST',headers:{'Content-Type':'application/json','Origin':'https://example.com'},body:'{}'})).status,403);
 const response=await fetch(base+'/user-scripts/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
 assert.deepEqual(await response.json(),{tabId:12});assert.deepEqual(calls,['userScriptsStatus','userScriptsOpenSettings']);
 bridge._handleMessage(JSON.stringify({event:'userscripts_available',data:{available:true}}));assert.equal(bridge.extensionInfo.userScripts.available,true);
 }finally{bridge.close();}
});
