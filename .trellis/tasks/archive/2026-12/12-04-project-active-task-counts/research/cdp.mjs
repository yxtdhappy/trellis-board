import fs from 'node:fs'
const input=JSON.parse(fs.readFileSync(0,'utf8'))
const targets=await(await fetch('http://127.0.0.1:9301/json/list')).json()
const ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl)
await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j})
const reply=new Promise((r,j)=>{ws.onmessage=event=>{const msg=JSON.parse(event.data);if(msg.id===1)msg.error?j(msg.error):r(msg.result)}})
ws.send(JSON.stringify({id:1,method:input.method||'Runtime.evaluate',params:input.params||{expression:input.expression,returnByValue:true,awaitPromise:true}}))
const result=await reply
if(input.screenshot){fs.writeFileSync(input.screenshot,Buffer.from(result.data,'base64'));console.log(input.screenshot)}else console.log(JSON.stringify(result))
ws.close()
