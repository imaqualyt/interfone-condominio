// Teste LOCAL: PORT=5199 DATABASE_URL= node server.js  e depois  node tests/local-ocupado.js
const WebSocket = require('ws');
const B = process.env.BASE || 'http://localhost:5199';
const W = B.replace(/^http/, 'ws') + '/ws';
const SENHA = process.env.PORTARIA_SENHA || '365';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function http(path, { method = 'GET', body, headers = {} } = {}) {
  const h = { ...headers };
  let b;
  if (body) { h['Content-Type'] = 'application/json'; b = JSON.stringify(body); }
  const r = await fetch(B + path, { method, headers: h, body: b });
  let json; try { json = await r.json(); } catch { json = {}; }
  return { status: r.status, json };
}
function cli(hello) {
  const ws = new WebSocket(W);
  const c = { ws, msgs: [] };
  ws.on('message', d => c.msgs.push(JSON.parse(d)));
  ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', ...hello })));
  c.send = m => ws.send(JSON.stringify(m));
  c.has = t => c.msgs.find(m => m.type === t);
  c.since = (n, t) => c.msgs.slice(n).find(m => m.type === t);
  c.close = () => { try { ws.close(); } catch {} };
  return c;
}

(async () => {
  let ok = 0, f = 0;
  const chk = (c, m) => { c ? ok++ : f++; console.log(c ? '✔' : '✘', m); };
  const N1 = 'ZZ Teste Ocupado A', N2 = 'ZZ Teste Ocupado B';
  const T1 = '21966660001', T2 = '21966660002';
  try {
    const a = await http('/api/registrar', { method: 'POST', body: { nome: N1, apto: '201', telefone: T1, papel: 'morador' } });
    const b = await http('/api/registrar', { method: 'POST', body: { nome: N2, apto: '202', telefone: T2, papel: 'morador' } });
    chk(a.status === 200 && b.status === 200, 'cadastrou moradores 201 e 202');
    const ua = a.json.usuario, ub = b.json.usuario;

    const port = cli({ kind: 'portaria', nome: 'Teste Ocupado' }); // sem senha
    const morA = cli({ kind: 'morador', userId: ua.id });
    const morAFundo = cli({ kind: 'morador', userId: ua.id }); // 2º socket, como o serviço 1.0.9
    const morB = cli({ kind: 'morador', userId: ub.id });
    await sleep(500);
    chk(!!port.has('hello:ok'), 'portaria entra no painel sem senha (hello:ok)');
    chk(!!morA.has('hello:ok') && !!morAFundo.has('hello:ok') && !!morB.has('hello:ok'), 'moradores autenticados');

    const histPainel = await http('/api/historico', { headers: { 'X-Portaria': '1' } });
    chk(histPainel.status === 200 && Array.isArray(histPainel.json), 'GET /api/historico com X-Portaria: 1 (sem senha) funciona');

    const histSenha = await http('/api/historico', { headers: { 'X-Portaria-Senha': SENHA } });
    chk(histSenha.status === 200 && Array.isArray(histSenha.json), 'GET /api/historico com senha (app antigo) continua ok');

    const telSem = await http('/api/portaria/telefone', { method: 'POST', headers: { 'X-Portaria': '1' }, body: { telefone: '21999999999' } });
    chk(telSem.status === 401, 'POST /api/portaria/telefone sem senha é recusado');

    const telErr = await http('/api/portaria/telefone', { method: 'POST', headers: { 'X-Portaria-Senha': '000' }, body: { telefone: '21999999999' } });
    chk(telErr.status === 401, 'POST /api/portaria/telefone com senha errada é recusado');

    const helloErr = cli({ kind: 'portaria', nome: 'X', senha: '000' });
    await sleep(400);
    chk(!!helloErr.has('erro') && helloErr.has('erro').codigo === 'senha_invalida', 'hello com senha errada ainda é recusado');
    helloErr.close();

    // A atende a portaria e fica em chamada. B liga para A.
    port.send({ type: 'call:start', alvo: { tipo: 'apto', apto: '201' }, timeout: 12 });
    await sleep(500);
    const inc = morA.has('call:incoming');
    chk(!!inc, '201 recebe a primeira chamada');
    if (inc) morA.send({ type: 'call:answer', callId: inc.callId });
    await sleep(400);
    chk(!!port.has('call:answered'), 'portaria e 201 estão em chamada ativa');

    const nFundo = morAFundo.msgs.length;
    const nB = morB.msgs.length;
    morB.send({ type: 'call:start', alvo: { tipo: 'apto', apto: '201' }, timeout: 8 });
    await sleep(800);
    const ended = morB.since(nB, 'call:ended') || morB.has('call:ended');
    chk(ended && ended.motivo === 'ocupado', 'quem liga para ocupado recebe motivo=ocupado (não indisponível)');
    chk(ended && /ocupada/i.test(ended.texto || ''), 'texto ao chamador é "Linha ocupada"');
    chk(!morAFundo.msgs.slice(nFundo).find(m => m.type === 'call:incoming'), 'socket extra do ocupado (serviço em fundo) NÃO recebe a chamada');

    const histA = await http('/api/historico?apto=201');
    const item = (histA.json || []).find(h => h.resultado === 'ocupado' || (h.tentativas || []).some(t => t.resultado === 'ocupado'));
    chk(!!item, 'histórico registra resultado ocupado');

    if (inc) port.send({ type: 'call:hangup', callId: inc.callId });
    await sleep(300);
    port.close(); morA.close(); morAFundo.close(); morB.close();
  } catch (e) {
    f++;
    console.log('✘ ERRO:', e.stack || e.message);
  }
  console.log(`\nResultado: ${ok} OK, ${f} falhas`);
  process.exit(f ? 1 : 0);
})();
