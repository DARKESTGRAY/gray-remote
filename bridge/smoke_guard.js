import WebSocket from "ws";
const server="ws://127.0.0.1:8787/ws"; const session=process.argv[2];
const ws=new WebSocket(server+(server.includes("?")?"&":"?")+"role=controller&session="+encodeURIComponent(session));
const pending=new Set();
function send(o){const id=o.id; pending.add(id); ws.send(JSON.stringify({type:"command_request",...o})); console.error("SEND",id);}
ws.on("open",()=>{
  send({id:"g1",action:"run_command",shell:"powershell",command:"Remove-Item -WhatIf C:\\nope.txt",destructive:true,confirmed:false});
  send({id:"g2",action:"run_command",shell:"powershell",command:"Write-Output SAFE-CONFIRMED",destructive:true,confirmed:true});
  send({id:"g3",action:"write_file",path:"C:\\Users\\PC\\AppData\\Local\\Temp\\opencode\\rsb-test.txt",content:"v1",destructive:true,confirmed:false});
});
ws.on("message",(buf)=>{const m=JSON.parse(buf.toString()); if(m.type==="command_result"||m.type==="error"){ console.log(JSON.stringify(m)); pending.delete(m.id); if(pending.size===0){ws.close(); process.exit(0);} }});
setTimeout(()=>{console.error("timeout"); process.exit(1);},30000);
