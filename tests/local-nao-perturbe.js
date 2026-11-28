// Teste LOCAL: PORT=5199 node server.js  e depois  node tests/local-nao-perturbe.js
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
  c.close = () => { try { ws.close(); } catch {} };
  return c;
}

(async () => {
  let ok = 0, f = 0;
  const chk = (c, m) => { c ? ok++ : f++; console.log(c ? '✔' : '✘', m); };
  const N1 = 'ZZ Teste NP Morador', N2 = 'ZZ Teste NP Prop';
  const T1 = '21977770001', T2 = '21977770002';
  const APT = '140';
  const ids = [];
  try {
    const a = await http('/api/registrar', { method: 'POST', body: { nome: N1, apto: APT, telefone: T1, papel: 'morador' } });
    const b = await http('/api/registrar', { method: 'POST', body: { nome: N2, apto: APT, telefone: T2, papel: 'proprietario' } });
    chk(a.status === 200 && b.status === 200, 'cadastrou morador e proprietário no apto 140');
    const ua = a.json.usuario, ub = b.json.usuario;
    ids.push(ua.id, ub.id);
    chk(String(ua.telefone).includes('7777') || String(ua.telefone).includes('70001'), 'o próprio cadastro devolve o telefone da pessoa');
    chk(ua.naoPerturbe === false, 'naoPerturbe inicia desligado');

    const cont = await http('/api/contatos');
    const apto = (cont.json.apartamentos || []).find(x => x.apto === APT);
    const tels = JSON.stringify(apto);
    chk(!tels.includes(T1) && !tels.includes(T2) && !tels.includes('••••'), 'contatos não trazem telefone de morador (nem mascarado)');
    chk(JSON.stringify(cont.json).includes('99403') || JSON.stringify(cont.json).includes('portariaTelefone'), 'telefone da portaria continua visível');

    const me = await http('/api/me', { headers: { 'X-User-Id': ua.id } });
    chk(me.status === 200 && (String(me.json.usuario.telefone).includes('7777') || String(me.json.usuario.telefone).includes('70001')), '/api/me devolve o próprio telefone');

    const meOutro = await http('/api/me', { headers: { 'X-User-Id': 'naoexiste' } });
    chk(meOutro.status === 401, '/api/me sem cadastro válido recusa');

    const np = await http('/api/nao-perturbe', { method: 'POST', headers: { 'X-User-Id': ua.id }, body: { ativo: true } });
    chk(np.status === 200 && np.json.naoPerturbe === true, 'liga Não perturbe no morador');

    const cont2 = await http('/api/contatos');
    const pessoas = ((cont2.json.apartamentos || []).find(x => x.apto === APT) || {}).moradores || [];
    const mor = pessoas.find(p => p.id === ua.id);
    const prop = pessoas.find(p => p.id === ub.id);
    chk(mor && mor.naoPerturbe === true && !mor.telefone, 'contatos indicam DND do morador e telefone vazio');
    chk(prop && !prop.naoPerturbe, 'proprietário continua atendendo');

    const port = cli({ kind: 'portaria', nome: 'Teste', senha: SENHA });
    const morWs = cli({ kind: 'morador', userId: ua.id });
    const propWs = cli({ kind: 'morador', userId: ub.id });
    await sleep(500);
    port.send({ type: 'call:start', alvo: { tipo: 'apto', apto: APT }, timeout: 8 });
    await sleep(800);
    chk(!morWs.has('call:incoming'), 'morador em Não perturbe NÃO recebe a chamada');
    chk(!!propWs.has('call:incoming'), 'proprietário (sem DND) recebe a chamada');
    if (propWs.has('call:incoming')) propWs.send({ type: 'call:decline', callId: propWs.has('call:incoming').callId });
    await sleep(400);
    port.close(); morWs.close(); propWs.close();

    await http('/api/nao-perturbe', { method: 'POST', headers: { 'X-User-Id': ub.id }, body: { ativo: true } });
    const port2 = cli({ kind: 'portaria', nome: 'Teste', senha: SENHA });
    const mor2 = cli({ kind: 'morador', userId: ua.id });
    const prop2 = cli({ kind: 'morador', userId: ub.id });
    await sleep(500);
    port2.send({ type: 'call:start', alvo: { tipo: 'apto', apto: APT }, timeout: 8 });
    await sleep(800);
    const ended = port2.msgs.find(m => m.type === 'call:ended');
    chk(ended && ended.motivo === 'nao_perturbe', 'se todos estão em DND, a chamada encerra com nao_perturbe');
    chk(ended && /Não perturbe/i.test(ended.texto || ''), 'texto ao chamador: ' + (ended && ended.texto));
    chk(!mor2.has('call:incoming') && !prop2.has('call:incoming'), 'ninguém do apto é tocado');
    const hist = await http('/api/historico?apto=' + APT);
    const blob = JSON.stringify(hist.json);
    chk(!blob.includes(T1) && !blob.includes(T2) && !blob.includes('••••'), 'histórico do apto não vaza telefone');
    port2.close(); mor2.close(); prop2.close();
  } finally {
    const lim = await http('/api/portaria/limpeza', {
      method: 'POST',
      headers: { 'X-Portaria-Senha': SENHA },
      body: { nomes: [N1, N2], telefones: [T1, T2], usuarioIds: ids, mensagemIds: [], aptosRecados: [] }
    });
    chk(lim.status === 200, 'limpeza dos cadastros de teste (removidos=' + (lim.json.usuariosRemovidos) + ')');
  }
  console.log(ok, 'ok,', f, 'falhas');
  process.exit(f ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
