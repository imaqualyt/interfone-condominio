// Teste da BUSCA POR NOME (1.0.15). Local:  PORT=5199 node server.js  e  node tests/local-busca.js
// Ao vivo: BASE=https://interfone-condominio-t64y.onrender.com node tests/local-busca.js
// 1) unidades.js: maiúsculas/acentos/parcial; 2) GET /api/busca só com nome/unidade/bloco/papel/Não perturbe;
// 3) navegador: /portaria/ e /morador/ filtram por nome e o botão de chamar continua lá. Limpa os cadastros.
const B = process.env.BASE || 'http://localhost:5199';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const U = require('../public/js/unidades.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function post(path, body, headers = {}) {
  const r = await fetch(B + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}
(async () => {
  let ok = 0, f = 0;
  const chk = (c, m) => { c ? ok++ : f++; console.log(c ? '✔' : '✘', m); };

  // 1) regra de correspondência (a mesma usada nas duas páginas web)
  const apto = { apto: '205', moradores: [{ nome: 'João Conceição' }, { nome: 'Daniel Souza' }] };
  chk(U.correspondeApto(apto, 'joao'), '"joao" acha "João" (sem acento)');
  chk(U.correspondeApto(apto, 'CONCEI'), 'parcial e sem diferenciar maiúsculas ("CONCEI")');
  chk(U.correspondeApto(apto, 'daniel'), '"daniel" acha "Daniel Souza"');
  chk(U.correspondeApto(apto, '205') && U.correspondeApto(apto, ''), 'busca por número continua igual (e vazio mostra tudo)');
  chk(!U.correspondeApto(apto, 'maria') && !U.correspondeApto(apto, '206'), 'não acha quem não está lá');

  // 2) API
  const nomeA = 'ZZ João Buscável Teste', nomeB = 'ZZ Daniel Buscável Teste';
  // Usa duas unidades VAZIAS (nunca mexe em quem já está cadastrado).
  const livres = (await (await fetch(B + '/api/contatos')).json()).apartamentos
    .filter(x => /^\d+$/.test(x.apto) && !x.moradores.length).map(x => x.apto);
  const [AP_A, AP_B] = [livres[livres.length - 1], livres[livres.length - 2]];
  const a = await post('/api/registrar', { nome: nomeA, apto: AP_A, telefone: '21955550005', papel: 'morador' });
  const b = await post('/api/registrar', { nome: nomeB, apto: AP_B, telefone: '21955550006', papel: 'morador' });
  chk(a.status === 200 && b.status === 200, `cadastros de teste nos aptos vazios ${AP_A} e ${AP_B}`);
  const ids = [a.json.usuario && a.json.usuario.id, b.json.usuario && b.json.usuario.id].filter(Boolean);
  const np = await post('/api/nao-perturbe', { ativo: true }, { 'X-User-Id': ids[1] });
  chk(np.status === 200, 'Não perturbe ligado no ' + AP_B + ' (teste)');
  const busca = async q => (await (await fetch(B + '/api/busca?q=' + encodeURIComponent(q))).json());
  const r1 = await busca('joao buscavel');
  const achou = (r1.resultados || []).find(x => x.nome === nomeA);
  chk(!!achou && achou.apto === AP_A, '/api/busca?q=joao buscavel acha o ' + AP_A + ' (sem acento)');
  const permitidos = new Set(['nome', 'apto', 'bloco', 'papel', 'naoPerturbe']);
  chk((r1.resultados || []).every(x => Object.keys(x).every(k => permitidos.has(k))), 'resultado só tem nome/apto/bloco/papel/naoPerturbe (sem telefone, sem id)');
  const bruto = JSON.stringify(await busca('buscavel teste'));
  chk(!bruto.includes('955550005') && !bruto.includes('955550006') && !bruto.includes(ids[0]), 'nenhum telefone nem id no JSON da busca');
  const r2 = await busca('DANIEL BUSCÁVEL');
  const d = (r2.resultados || []).find(x => x.nome === nomeB);
  chk(!!d && d.naoPerturbe === true, 'maiúsculas + acento na busca; Não perturbe aparece (naoPerturbe=true)');
  chk(((await busca('z')).resultados || []).length === 0, 'busca com menos de 2 letras não lista todo mundo');
  const contatos = JSON.stringify(await (await fetch(B + '/api/contatos')).json());
  chk(!contatos.includes('955550005'), '/api/contatos continua sem telefone de morador');

  // 3) navegador
  let puppeteer = null;
  try { puppeteer = require('puppeteer-core'); } catch {}
  if (puppeteer && require('fs').existsSync(CHROME)) {
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
    try {
      const p = await browser.newPage();
      await p.goto(B + '/portaria/', { waitUntil: 'networkidle2' });
      await p.type('#p-nome', 'ZZ Portaria Busca');
      await p.click('#p-entrar');
      await p.waitForSelector('#lista-aptos .apto', { timeout: 30000 });
      await p.type('#busca', 'joao buscavel');
      await sleep(300);
      const vis = await p.$$eval('#lista-aptos .apto', els => els.map(e => ({ apto: e.dataset.apto, botao: !!e.querySelector('.ligar-apto'), marcado: !!e.querySelector('mark.achado') })));
      chk(vis.length === 1 && vis[0].apto === AP_A && vis[0].botao && vis[0].marcado, '/portaria/: "joao buscavel" mostra só o ' + AP_A + ', com nome marcado e botão Chamar (' + JSON.stringify(vis) + ')');
      const texto = await p.$eval('#lista-aptos', e => e.textContent);
      chk(!/955550005/.test(texto), '/portaria/: nenhum telefone no resultado');
      await p.click('#busca', { clickCount: 3 }); await p.type('#busca', AP_B); await sleep(200);
      const porNum = await p.$$eval('#lista-aptos .apto', els => els.map(e => e.dataset.apto));
      chk(porNum.includes(AP_B) && porNum.every(x => x.includes(AP_B)), '/portaria/: busca por número continua (' + AP_B + ')');
      const temNP = await p.$eval(`#lista-aptos .apto[data-apto="${AP_B}"]`, e => e.textContent.includes('Não perturbe'));
      chk(temNP, '/portaria/: ' + AP_B + ' mostra o aviso de Não perturbe');

      const m = await browser.newPage();
      const usuario = a.json.usuario;
      await m.evaluateOnNewDocument(u => { sessionStorage.setItem('interfone.usuario', JSON.stringify(u)); }, usuario);
      await m.goto(B + '/morador/', { waitUntil: 'networkidle2' });
      await m.waitForSelector('#lista-contatos .apto', { timeout: 30000 });
      await m.type('#busca-morador', 'DANIEL buscável');
      await sleep(600);
      const vm = await m.$$eval('#lista-contatos .apto', els => els.map(e => ({ apto: e.dataset.apto, botao: !!e.querySelector('.ligar-apto') })));
      chk(vm.length === 1 && vm[0].apto === AP_B && vm[0].botao, '/morador/: "DANIEL buscável" mostra só o ' + AP_B + ' com botão Ligar (' + JSON.stringify(vm) + ')');
    } catch (e) {
      chk(false, 'teste no navegador: ' + e.message);
    } finally { await browser.close(); }
  } else console.log('(sem Chrome/puppeteer: pulando o teste no navegador)');

  const lim = await post('/api/portaria/limpeza', { usuarioIds: ids, nomes: [nomeA, nomeB] }, { 'X-Portaria-Senha': process.env.PORTARIA_SENHA || '365' });
  chk(lim.status === 200, 'limpeza dos cadastros de teste (' + JSON.stringify(lim.json) + ')');
  console.log(`\n${ok} OK, ${f} falhas`);
  process.exit(f ? 1 : 0);
})();
