// Teste LOCAL: PING_SEG=5 PORT=5199 node server.js  e depois  node tests/local-zumbi.js
// Um socket que para de responder ao ping (zumbi) deve ser derrubado em ~2 pings
// e a chamada passa a ser tratada como offline (não fica tocando num aparelho morto).
const WebSocket = require('ws');
const B = process.env.BASE || 'http://localhost:5199';
const W = B.replace(/^http/, 'ws') + '/ws';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function http(path, body) {
  const r = await fetch(B + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  return { status: r.status, json: await r.json().catch(() => ({})) };
}
(async () => {
  let ok = 0, f = 0;
  const chk = (c, m) => { c ? ok++ : f++; console.log(c ? '✔' : '✘', m); };
  const r = await http('/api/registrar', { nome: 'ZZ Teste Zumbi', apto: '203', telefone: '21955550003', papel: 'morador' });
  chk(r.status === 200, 'cadastro de teste no 203');
  const id = r.json.usuario.id;
  const z = new WebSocket(W, { autoPong: false });
  const msgs = [];
  let fechou = null;
  z.on('message', d => msgs.push(JSON.parse(d)));
  z.on('close', () => { fechou = Date.now(); });
  await new Promise(res => z.on('open', res));
  z.send(JSON.stringify({ type: 'hello', kind: 'morador', userId: id, origem: 'servico' }));
  await sleep(500);
  const hello = msgs.find(m => m.type === 'hello:ok');
  chk(hello && hello.origem === 'servico', 'hello:ok devolve origem=servico');
  const t0 = Date.now();
  for (let i = 0; i < 40 && !fechou; i++) await sleep(500);
  chk(!!fechou, 'socket zumbi (não responde ping) foi derrubado em ' + (fechou ? ((fechou - t0) / 1000).toFixed(1) + ' s' : 'nunca'));
  const lim = await fetch(B + '/api/portaria/limpeza', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Portaria-Senha': process.env.PORTARIA_SENHA || '365' }, body: JSON.stringify({ usuarioIds: [id], nomes: ['ZZ Teste Zumbi'] }) });
  chk(lim.status === 200, 'limpeza do cadastro de teste');
  console.log(`\n${ok} OK, ${f} falhas`);
  process.exit(f ? 1 : 0);
})();
