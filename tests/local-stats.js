// Teste LOCAL (1.0.14): PORT=5199 node server.js > /tmp/srv.log  e depois  LOG=/tmp/srv.log node tests/local-stats.js
// - hello do serviço com inicio/versao aparece no log
// - pedido {reiniciarIce:true} e oferta nova passam pelo servidor durante a chamada ativa
// - call:stats vira uma linha [rtc] no log; fechamento do socket loga codigo= e vida=
const fs = require('fs');
const WebSocket = require('ws');
const B = process.env.BASE || 'http://localhost:5199';
const W = B.replace(/^http/, 'ws') + '/ws';
const LOG = process.env.LOG || ''; // sem LOG (ex.: contra o Render) pula as checagens do log
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function http(path, body) {
  const r = await fetch(B + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  return { status: r.status, json: await r.json().catch(() => ({})) };
}
function abrir(hello) {
  return new Promise(res => {
    const ws = new WebSocket(W);
    ws.msgs = [];
    ws.on('message', d => ws.msgs.push(JSON.parse(d)));
    ws.on('open', () => { ws.send(JSON.stringify({ type: 'hello', ...hello })); setTimeout(() => res(ws), 400); });
  });
}
const esperar = async (ws, f, ms = 4000) => { for (let i = 0; i < ms / 100; i++) { const m = ws.msgs.find(f); if (m) return m; await sleep(100); } return null; };
(async () => {
  let ok = 0, f = 0;
  const chk = (c, m) => { c ? ok++ : f++; console.log(c ? '✔' : '✘', m); };
  const r = await http('/api/registrar', { nome: 'ZZ Teste Stats', apto: '204', telefone: '21955550004', papel: 'morador' });
  chk(r.status === 200, 'cadastro de teste no 204');
  const id = r.json.usuario.id;
  const serv = await abrir({ kind: 'morador', userId: id, origem: 'servico', inicio: 'sistema', versao: '1.0.14' });
  const mor = await abrir({ kind: 'morador', userId: id, origem: 'app', versao: '1.0.14' });
  const por = await abrir({ kind: 'portaria', nome: 'ZZ Portaria Stats', origem: 'app' });
  por.send(JSON.stringify({ type: 'call:start', alvo: { tipo: 'apto', apto: '204' } }));
  const inc = await esperar(mor, m => m.type === 'call:incoming');
  chk(!!inc, 'morador (app) recebeu a chamada');
  serv.send(JSON.stringify({ type: 'call:decline', callId: inc.callId })); // serviço sai da fila (ACK)
  mor.send(JSON.stringify({ type: 'call:answer', callId: inc.callId }));
  chk(!!(await esperar(por, m => m.type === 'call:answered')), 'portaria recebeu call:answered');
  mor.send(JSON.stringify({ type: 'rtc', callId: inc.callId, data: { reiniciarIce: true } }));
  chk(!!(await esperar(por, m => m.type === 'rtc' && m.data && m.data.reiniciarIce === true)), 'pedido de reinício de ICE repassado a quem ligou');
  por.send(JSON.stringify({ type: 'rtc', callId: inc.callId, data: { sdp: { type: 'offer', sdp: 'v=0 reinicio' } } }));
  chk(!!(await esperar(mor, m => m.type === 'rtc' && m.data && m.data.sdp && m.data.sdp.sdp === 'v=0 reinicio')), 'oferta com reinício repassada a quem atendeu');
  mor.send(JSON.stringify({ type: 'call:stats', callId: inc.callId, stats: { local: 'relay', remoto: 'srflx', protocolo: 'udp', perdaPct: 2.5, ocultadoPct: 4, jitterMs: 30, rttMs: 140, buracos: 3, micSilencioso: 0, quedas: 2, reinicios: 1, duracao: 42, vivaVoz: true, tela: 'frente', lixo: '<script>' } }));
  await sleep(300);
  mor.send(JSON.stringify({ type: 'call:hangup' }));
  await sleep(300);
  mor.close(1000, 'teste');
  serv.close();
  por.close();
  await sleep(600);
  const log = LOG ? fs.readFileSync(LOG, 'utf8') : null;
  if (log) {
  chk(/\[ws\] conectou morador\/204\/ZZ Teste Stats \(servico\) inicio=sistema v1\.0\.14/.test(log), 'log do hello do serviço com inicio=sistema e versão');
  const linha = log.split('\n').find(l => l.includes('[rtc] ' + inc.callId));
  chk(!!linha && /caminho=relay\/udp>srflx/.test(linha) && /perdaRecebida=2\.5%/.test(linha) && /quedasIce=2/.test(linha) && /reinicios=1/.test(linha) && !linha.includes('<'), 'linha [rtc] com caminho/perda/quedas: ' + (linha || '').trim());
  chk(/\[ws\] saiu morador\/204\/ZZ Teste Stats \(app\) codigo=1000 motivo=teste vida=\d+s/.test(log), 'saída loga codigo=1000 e vida');
  } else console.log('(sem LOG: confira a linha [rtc] ' + inc.callId + ' nos logs do servidor)');
  const lim = await fetch(B + '/api/portaria/limpeza', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Portaria-Senha': process.env.PORTARIA_SENHA || '365' }, body: JSON.stringify({ usuarioIds: [id], nomes: ['ZZ Teste Stats'] }) });
  chk(lim.status === 200, 'limpeza do cadastro de teste');
  console.log(`\n${ok} OK, ${f} falhas`);
  process.exit(f ? 1 : 0);
})();
