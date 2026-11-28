// Teste LOCAL: PORT=5199 node server.js &  e depois  node tests/local-reentrega.js
const WebSocket = require('ws');
const B='http://localhost:5199', W='ws://localhost:5199/ws';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const post=async(p,b)=>(await fetch(B+p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)})).json();
function cli(hello){const ws=new WebSocket(W);const c={ws,msgs:[]};ws.on('message',d=>c.msgs.push(JSON.parse(d)));ws.on('open',()=>ws.send(JSON.stringify({type:'hello',...hello})));c.send=m=>ws.send(JSON.stringify(m));c.has=t=>c.msgs.find(m=>m.type===t);return c;}
(async()=>{
 let ok=0,f=0;const chk=(c,m)=>{c?ok++:f++;console.log(c?'✔':'✘',m)};
 const a=await post('/api/registrar',{nome:'ZZ Teste A',apto:'301',telefone:'21999990001',papel:'morador'});
 const b=await post('/api/registrar',{nome:'ZZ Teste B',apto:'302',telefone:'21999990002',papel:'morador'});
 const ua=a.usuario||a, ub=b.usuario||b; console.log(ua.id,ub.id);
 const bTask=cli({kind:'morador',userId:ub.id});
 const bUnrelated=cli({kind:'morador',userId:ua.id});
 await sleep(500);
 const chamador=bUnrelated;
 chamador.send({type:'call:start',alvo:{tipo:'apto',apto:'302'}});
 await sleep(800);
 chk(bTask.has('call:incoming'),'socket do serviço (B1) recebeu call:incoming');
 const bApp=cli({kind:'morador',userId:ub.id});
 await sleep(800);
 const inc=bApp.has('call:incoming');
 chk(inc,'app (B2) que conectou durante o toque recebeu a chamada em andamento');
 // serviço recusa a sua cópia; app ainda toca
 bTask.send({type:'call:decline',callId:bTask.has('call:incoming').callId});
 await sleep(500);
 chk(!chamador.msgs.some(m=>m.type==='call:ended'),'chamada continua tocando no app depois que o serviço recusou');
 bApp.send({type:'call:answer',callId:inc.callId});
 await sleep(500);
 chk(chamador.has('call:answered'),'app atende e o chamador recebe call:answered');
 chamador.send({type:'call:hangup'});
 await sleep(300);
 // quem NÃO é alvo não recebe
 const x=cli({kind:'morador',userId:ua.id}); await sleep(300);
 chk(!x.has('call:incoming'),'conexão de outro apto não recebe chamada');
 console.log(ok,'ok',f,'falhas');process.exit(f?1:0);
})();
