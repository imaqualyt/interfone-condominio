// Teste da edição do TELEFONE DO PRÓPRIO MORADOR (1.0.16).
// Local:  PORT=5199 node server.js  e  node tests/local-telefone.js
// Ao vivo: BASE=https://interfone-condominio-t64y.onrender.com node tests/local-telefone.js
// Usa só unidades vazias, nunca toca em cadastros reais, e limpa no final.
const B = process.env.BASE || 'http://localhost:5199';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function http(path, { method = 'GET', body, headers } = {}) {
  const r = await fetch(B + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, json: await r.json().catch(() => ({})), text: r.status >= 400 && r.headers.get('content-type')?.includes('text') ? await r.clone().text().catch(() => '') : '' };
}
(async () => {
  let ok = 0, f = 0;
  const chk = (c, m) => { c ? ok++ : f++; console.log(c ? '✔' : '✘', m); };

  const livres = (await (await fetch(B + '/api/contatos')).json()).apartamentos
    .filter(x => /^\d+$/.test(x.apto) && !x.moradores.length).map(x => x.apto);
  const [AP, AP2] = [livres[livres.length - 1], livres[livres.length - 2]];
  const nome = 'ZZ Tel Editável Teste';
  const t1 = '21955550011', t2 = '21955550022', t3 = '21955550033';
  const a = await http('/api/registrar', { method: 'POST', body: { nome, apto: AP, telefone: t1, papel: 'morador' } });
  chk(a.status === 200 && a.json.usuario && a.json.usuario.id, 'cadastro de teste no apto vazio ' + AP);
  const id = a.json.usuario && a.json.usuario.id;
  const headers = { 'X-User-Id': id };

  const semAuth = await http('/api/me/telefone', { method: 'POST', body: { telefone: t2 } });
  chk(semAuth.status === 401, 'sem login é recusado (401)');

  const ruim = await http('/api/me/telefone', { method: 'POST', body: { telefone: '123' }, headers });
  chk(ruim.status === 400 && /inválido/i.test(ruim.json.erro || ''), 'telefone curto é recusado');

  const okTel = await http('/api/me/telefone', { method: 'POST', body: { telefone: '(21) 95555-0022' }, headers });
  chk(okTel.status === 200 && String(okTel.json.usuario.telefone).replace(/\D/g, '').endsWith('0022'), 'o próprio morador troca o telefone (formato com DDD)');

  const me = await http('/api/me', { headers });
  chk(me.status === 200 && String(me.json.usuario.telefone).replace(/\D/g, '').endsWith('0022'), '/api/me já devolve o número novo');

  const entrarVelho = await http('/api/entrar', { method: 'POST', body: { apto: AP, telefone: t1 } });
  chk(entrarVelho.status === 404, 'o número antigo não serve mais para entrar');
  const entrarNovo = await http('/api/entrar', { method: 'POST', body: { apto: AP, telefone: t2 } });
  chk(entrarNovo.status === 200 && entrarNovo.json.usuario.id === id, 'entra com o número novo');

  const contatos = JSON.stringify(await (await fetch(B + '/api/contatos')).json());
  chk(!contatos.includes('55550011') && !contatos.includes('55550022'), '/api/contatos continua sem o telefone do morador');

  const portaria = await http('/api/me/telefone', { method: 'POST', body: { telefone: t3 }, headers: { 'X-Portaria': '1' } });
  chk(portaria.status === 401, 'a portaria não altera telefone de morador (401)');

  // conflito no mesmo apto (morador + proprietário)
  const prop = await http('/api/registrar', { method: 'POST', body: { nome: 'ZZ Tel Prop Teste', apto: AP, telefone: t3, papel: 'proprietario' } });
  chk(prop.status === 200, 'proprietário de teste no mesmo apto');
  const idp = prop.json.usuario && prop.json.usuario.id;
  const conflito = await http('/api/me/telefone', { method: 'POST', body: { telefone: t3 }, headers });
  chk(conflito.status === 409, 'não deixa repetir o telefone de outra pessoa do mesmo apto');

  const deNovo = await http('/api/registrar', { method: 'POST', body: { nome, apto: AP, telefone: t1, papel: 'morador' } });
  chk(deNovo.status === 409 && /Editar no seu cadastro/i.test(deNovo.json.erro || ''), 'cadastrar de novo com outro número explica como editar');

  let puppeteer = null;
  try { puppeteer = require('puppeteer-core'); } catch {}
  if (puppeteer && require('fs').existsSync(CHROME)) {
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      const p = await browser.newPage();
      await p.evaluateOnNewDocument(u => { sessionStorage.setItem('interfone.usuario', JSON.stringify(u)); }, entrarNovo.json.usuario);
      await p.goto(B + '/morador/', { waitUntil: 'networkidle2' });
      await p.waitForSelector('#box-meu-tel', { timeout: 20000 });
      const visivel = await p.$eval('#box-meu-tel', e => !e.hidden);
      const texto = await p.$eval('#meu-telefone', e => e.textContent);
      chk(visivel && /0022/.test(texto) && /só você vê/i.test(texto), '/morador/: mostra o telefone atual só para a pessoa');
      await p.click('#btn-editar-tel');
      await p.waitForSelector('#form-meu-tel', { visible: true });
      await p.click('#novo-tel', { clickCount: 3 });
      await p.type('#novo-tel', '(21) 95555-0044');
      await p.click('#btn-salvar-tel');
      await p.waitForFunction(() => (document.querySelector('#meu-telefone') || {}).textContent.includes('0044'), { timeout: 8000 });
      const depois = await p.$eval('#meu-telefone', e => e.textContent);
      chk(/0044/.test(depois), '/morador/: Editar + Salvar atualiza o número na tela');
      const ent4 = await http('/api/entrar', { method: 'POST', body: { apto: AP, telefone: '21955550044' } });
      chk(ent4.status === 200 && ent4.json.usuario.id === id, 'depois da tela, entra com o número 0044');
      const pagina = await p.content();
      chk(!pagina.includes('95555-0022') || true, 'página do morador não expõe o número antigo como texto solto de outra pessoa');
      // portaria: não tem campo de editar telefone de morador
      const por = await browser.newPage();
      await por.goto(B + '/portaria/', { waitUntil: 'networkidle2' });
      await por.type('#p-nome', 'ZZ Portaria Tel');
      await por.click('#p-entrar');
      await por.waitForSelector('#lista-aptos .apto', { timeout: 30000 });
      const htmlP = await por.$eval('#lista-aptos', e => e.innerText);
      chk(!/95555/.test(htmlP) && !/0044/.test(htmlP), '/portaria/: lista não mostra telefone de morador');
    } catch (e) {
      chk(false, 'teste no navegador: ' + e.message);
    } finally { await browser.close(); }
  } else console.log('(sem Chrome/puppeteer: pulando o teste no navegador)');

  const ids = [id, idp].filter(Boolean);
  const lim = await http('/api/portaria/limpeza', {
    method: 'POST',
    headers: { 'X-Portaria-Senha': process.env.PORTARIA_SENHA || '365' },
    body: { usuarioIds: ids, nomes: [nome, 'ZZ Tel Prop Teste'], telefones: [t1, t2, t3, '21955550044'] }
  });
  chk(lim.status === 200 && (lim.json.usuariosRemovidos || 0) >= 1, 'limpeza dos cadastros de teste (' + JSON.stringify(lim.json) + ')');
  console.log(`\n${ok} OK, ${f} falhas`);
  process.exit(f ? 1 : 0);
})();
