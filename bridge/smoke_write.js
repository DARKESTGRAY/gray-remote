import WebSocket from "ws";
const server="ws://127.0.0.1:8787/ws"; const session=process.argv[2];
const ws=new WebSocket(server+(server.includes("?")?"&":"?")+"role=controller&session="+encodeURIComponent(session));
const pending=new Set();
function send(o){const id=o.id; pending.add(id); ws.send(JSON.stringify({type:"command_request",...o})); console.error("SEND",id);}
ws.on("open",()=>{
  send({id:"w1",action:"write_file",path:"C:\\Users\\PC\\AppData\\Local\\Temp\\opencode\\rsb-test.txt",content:"v1",destructive:true,confirmed:true});
});
let step=1;
ws.on("message",(buf)=>{const m=JSON.parse(buf.toString()); if(m.type==="command_result"||m.type==="error"){ console.log(JSON.stringify(m)); pending.delete(m.id);
  if(step===1 && pending.size===0){ step=2; send({id:"w2",action:"write_file",path:"C:\\Users\\PC\\AppData\\Local\\Temp\\opencode\\rsb-test.txt",content:"v2-overwrite",destructive:true,confirmed:true}); return; }
  if(step===2 && pending.size===0){ step=3; send({id:"w3",action:"read_file",path:"C:\\Users\\PC\\AppData\\Local\\Temp\\opencode\\rsb-test.txt"}); return; }
  if(step===3 && pending.size===0){ ws.close(); process.exit(0);} }});
setTimeout(()=>{console.error("timeout"); process.exit(1);},30000);
