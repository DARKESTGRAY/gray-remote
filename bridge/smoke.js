import WebSocket from "ws";
const server = process.argv[2] || "ws://127.0.0.1:8787/ws";
const session = process.argv[3];
if (!session) { console.error("usage: node smoke.js <wsurl> <session>"); process.exit(2); }
const url = server + (server.includes("?")?"&":"?") + "role=controller&session=" + encodeURIComponent(session);
const ws = new WebSocket(url);
const results = [];
const pending = new Set();
function send(obj){ const id=obj.id||("t-"+Math.random().toString(16).slice(2,8)); obj={type:"command_request",id,...obj}; pending.add(id); ws.send(JSON.stringify(obj)); console.error("SEND",id,obj.action); }
ws.on("open", ()=>{ console.error("connected"); 
  send({id:"t1",action:"system_info"});
  send({id:"t2",action:"list_files",path:"C:\\rman"});
  send({id:"t3",action:"check_processes",query:"rsb"});
  send({id:"t4",action:"run_command",shell:"powershell",command:"Write-Output 'hello-from-agent'; $PSVersionTable.PSVersion.ToString()"});
});
ws.on("message",(buf)=>{
  const msg=JSON.parse(buf.toString());
  if (msg.type==="command_result"||msg.type==="error") {
    console.log(JSON.stringify(msg));
    if (msg.id) pending.delete(msg.id);
    if (pending.size===0) { console.error("ALL DONE"); ws.close(); process.exit(0); }
  } else { console.error("EVENT", msg.type); }
});
ws.on("error",(e)=>{ console.error("err",e.message); process.exit(1); });
setTimeout(()=>{ console.error("TIMEOUT pending="+[...pending].join(",")); process.exit(1); }, 30000);
