// Servidor do interfone: HTTP estático + API REST + WebSocket (sinalização WebRTC e roteamento de chamadas).
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { db, salvar, blocoDe, aptoExiste, normalizarUnidade, apartamentos, iniciarPersistencia, persist } = require('./store');
const anexarMensagens = require('./mensagens_api');

const PORT = Number(process.env.PORT || 5180);
const TIMEOUT_PADRAO = Number(process.env.TIMEOUT || 30); // segundos por número
const PAPEIS = ['morador', 'proprietario'];
const ROTULO = { morador: 'Morador', proprietario: 'Proprietário' };
// Senha do painel da portaria. Padrão 365; em produção use a env PORTARIA_SENHA.
const PORTARIA_SENHA = String(process.env.PORTARIA_SENHA || '365').trim();

function senhaPortariaOk(s) {
  const a = Buffer.from(String(s == null ? '' : s).trim(), 'utf8');
  const b = Buffer.from(PORTARIA_SENHA, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
function senhaDaReq(req) {
  const h = req.headers && (req.headers['x-portaria-senha'] || req.headers['X-Portaria-Senha']);
  if (h != null && String(h).trim() !== '') return h;
  if (req.body && req.body.senha != null) return req.body.senha;
  return '';
}
function exigirSenhaPortaria(req, res) {
  if (senhaPortariaOk(senhaDaReq(req))) return true;
  res.status(401).json({ erro: 'Senha incorreta' });
  return false;
}

// Painel da portaria: a senha NÃO é mais exigida para entrar (WS/API).
// Apps antigos ainda podem mandar a senha. Alterar o telefone da portaria
// (POST /api/portaria/telefone) e a limpeza de teste continuam exigindo PORTARIA_SENHA.
function ehPainelPortaria(req) {
  if (senhaPortariaOk(senhaDaReq(req))) return true;
  const h = req.headers && (req.headers['x-portaria'] || req.headers['x-portaria-painel']);
  if (h != null && String(h).trim() !== '' && String(h).trim() !== '0') return true;
  if (req.body && (req.body.kind === 'portaria' || req.body.painel === 'portaria')) return true;
  if (req.query && (req.query.kind === 'portaria' || req.query.painel === 'portaria')) return true;
  return false;
}
function exigirPainelPortaria(req, res) {
  if (ehPainelPortaria(req)) return true;
  res.status(401).json({ erro: 'Não autorizado.' });
  return false;
}

function turnRestCredencial(secret, ttlSeg = 3600) {
  const username = String(Math.floor(Date.now() / 1000) + ttlSeg);
  const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
  return { username, credential };
}

// ICE: STUN público + TURN configurável (TURN_URLS / TURN_USERNAME / TURN_CREDENTIAL
// ou TURN_SECRET no modo coturn REST). Sem env, tenta o Open Relay com auth estática
// (pode exigir conta própria da Metered — nesse caso defina as variáveis).
function iceServers() {
  const lista = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.relay.metered.ca:80' }
  ];
  const urls = String(process.env.TURN_URLS || '').split(',').map(s => s.trim()).filter(Boolean);
  const user = String(process.env.TURN_USERNAME || '').trim();
  const cred = String(process.env.TURN_CREDENTIAL || '').trim();
  const secret = String(process.env.TURN_SECRET || '').trim();
  const padraoOpenRelay = [
    'turn:staticauth.openrelay.metered.ca:80',
    'turn:staticauth.openrelay.metered.ca:443',
    'turn:staticauth.openrelay.metered.ca:443?transport=tcp'
  ];
  if (user && cred) {
    const dest = urls.length ? urls : padraoOpenRelay;
    dest.forEach(u => lista.push({ urls: u, username: user, credential: cred }));
  } else {
    const dest = urls.length ? urls : padraoOpenRelay;
    const auth = turnRestCredencial(secret || 'openrelayprojectsecret');
    dest.forEach(u => lista.push({ urls: u, username: auth.username, credential: auth.credential }));
  }
  return lista;
}


const app = express();
app.use(express.json({ limit: '12mb' }));
app.use(express.urlencoded({ extended: true, limit: '12mb' }));

const uid = () => crypto.randomBytes(6).toString('hex');
const soDigitos = t => String(t || '').replace(/\D/g, '');

// Número da portaria: o valor salvo no painel (db.portariaTelefone) sempre prevalece.
// PORTARIA_TELEFONE só entra como padrão quando ainda não houve cadastro nesta instância
// (no plano free do Render o arquivo zera no reinício, e o padrão volta a valer).
function portariaTelefoneAtual() {
  if (Object.prototype.hasOwnProperty.call(db, 'portariaTelefone')) return soDigitos(db.portariaTelefone);
  return soDigitos(process.env.PORTARIA_TELEFONE || '');
}
function formatarTelefone(t) {
  let d = soDigitos(t);
  if (!d) return '';
  let prefixo = '';
  if (d.length >= 12 && d.startsWith('55')) { prefixo = '+55 '; d = d.slice(2); }
  if (d.length === 11) return `${prefixo}(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `${prefixo}(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return (prefixo + d).trim();
}
function publicPortariaTel() {
  const d = portariaTelefoneAtual();
  return { portariaTelefone: formatarTelefone(d), portariaTelefoneDigitos: d };
}

// ---------------------------------------------------------------- conexões
const conexoes = new Set(); // ws autenticados
const chamadas = new Map(); // id -> chamada

const enviar = (ws, obj) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); };
const socketsDoUsuario = id => [...conexoes].filter(w => w.kind === 'morador' && w.userId === id);
const socketsPortaria = () => [...conexoes].filter(w => w.kind === 'portaria');
const ORIGENS = new Set(['app', 'servico', 'web']);
const rotuloWs = w => (w && w.kind === 'portaria'
  ? ('portaria/' + (w.nome || 'Portaria'))
  : (w && w.kind === 'morador' && w.usuario)
    ? ('morador/' + w.usuario.apto + '/' + w.usuario.nome)
    : 'nao-autenticado') + (w && w.origem ? ' (' + w.origem + ')' : '');
// Telefone do morador: só vai no cadastro/entrada/ /api/me da PRÓPRIA pessoa.
// Nos demais payloads o campo fica '' para apps 1.0.8–1.0.10 não quebrarem
// (eles interpolam m['telefone']; null viraria a palavra "null").
const publico = (u, { proprio } = {}) => {
  const o = {
    id: u.id, nome: u.nome, apto: u.apto, papel: u.papel,
    telefone: proprio ? formatarTelefone(u.telefone) : '',
    naoPerturbe: !!u.naoPerturbe
  };
  if (u.bloco) o.bloco = u.bloco;
  return o;
};

function moradorDaReq(req, res) {
  const id = (req.headers['x-user-id'] || (req.body && req.body.userId) || req.query.userId || '').toString();
  const u = db.usuarios.find(x => x.id === id);
  if (!u) { res.status(401).json({ erro: 'Não autorizado.' }); return null; }
  return u;
}

function sanitizarTentativas(tent) {
  return (tent || []).map(t => ({ papel: t.papel, nome: t.nome, resultado: t.resultado }));
}
function sanitizarHistoricoItem(h) {
  if (!h || typeof h !== 'object') return h;
  return { ...h, tentativas: sanitizarTentativas(h.tentativas) };
}
function mensagemNaoPerturbe(lista) {
  if (lista && lista.length === 1) {
    const r = (ROTULO[lista[0].papel] || 'Morador').toLowerCase();
    return 'O ' + r + ' está em Não perturbe';
  }
  return 'O apartamento está em Não perturbe';
}

let presencaTimer = null;
function transmitirPresenca() {
  clearTimeout(presencaTimer);
  presencaTimer = setTimeout(() => conexoes.forEach(w => enviar(w, { type: 'contatos:update' })), 150);
}

// ---------------------------------------------------------------- API REST
app.post('/api/registrar', (req, res) => {
  const nome = String(req.body.nome || '').trim();
  const apto = normalizarUnidade(req.body.apto || '');
  const papel = String(req.body.papel || '');
  const telefone = soDigitos(req.body.telefone);
  if (nome.length < 2) return res.status(400).json({ erro: 'Informe seu nome.' });
  if (!aptoExiste(apto)) return res.status(400).json({ erro: 'Apartamento não encontrado no condomínio.' });
  if (!PAPEIS.includes(papel)) return res.status(400).json({ erro: 'Escolha: morador ou proprietário.' });
  if (telefone.length < 10 || telefone.length > 13) return res.status(400).json({ erro: 'Telefone inválido (use DDD + número).' });
  const existente = db.usuarios.find(u => u.apto === apto && u.papel === papel);
  if (existente) {
    if (existente.telefone === telefone) return res.json({ ...respostaMe(existente), jaCadastrado: true });
    return res.status(409).json({ erro: `Já existe um ${ROTULO[papel].toLowerCase()} cadastrado no apto ${apto}. Para trocar o telefone, entre com o número atual e toque em Editar no seu cadastro.` });
  }
  const u = { id: uid(), nome, apto, telefone, papel, criadoEm: new Date().toISOString() };
  const bloco = blocoDe(apto);
  if (bloco) u.bloco = bloco;
  db.usuarios.push(u);
  salvar();
  transmitirPresenca();
  res.json({ ...respostaMe(u) });
});

app.post('/api/entrar', (req, res) => {
  const apto = normalizarUnidade(req.body.apto || '');
  const telefone = soDigitos(req.body.telefone);
  const u = db.usuarios.find(x => x.apto === apto && x.telefone === telefone);
  if (!u) return res.status(404).json({ erro: 'Cadastro não encontrado. Confira apartamento e telefone.' });
  res.json(respostaMe(u));
});

app.get('/api/apartamentos', (req, res) => res.json(apartamentos));

app.get('/api/contatos', (req, res) => {
  const lista = apartamentos.map(a => {
    const item = {
      apto: a.apto,
      moradores: db.usuarios
        .filter(u => u.apto === a.apto)
        .sort((x, y) => PAPEIS.indexOf(x.papel) - PAPEIS.indexOf(y.papel))
        .map(u => ({ ...publico(u), online: socketsDoUsuario(u.id).length > 0 }))
    };
    if (a.bloco) item.bloco = a.bloco;
    return item;
  });
  const blocos = [...new Set(apartamentos.map(a => a.bloco).filter(Boolean))];
  res.json({ apartamentos: lista, portariaOnline: socketsPortaria().length > 0, blocos, ...publicPortariaTel() });
});

// 1.0.15: busca por nome (ou unidade). Sem maiúsculas/acentos: "joao" acha "João".
// Privacidade: devolve SÓ nome, unidade, bloco, papel e Não perturbe — nunca telefone ou id.
const normalizarBusca = t => String(t == null ? '' : t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
app.get('/api/busca', (req, res) => {
  const q = normalizarBusca(String(req.query.q || '').slice(0, 60));
  if (q.length < 2) return res.json({ q, resultados: [] });
  const blocoDe = apto => (apartamentos.find(a => a.apto === apto) || {}).bloco;
  const resultados = db.usuarios
    .filter(u => normalizarBusca(u.nome).includes(q) || String(u.apto).toLowerCase().includes(q))
    .sort((x, y) => String(x.apto).localeCompare(String(y.apto), 'pt-BR', { numeric: true }) || PAPEIS.indexOf(x.papel) - PAPEIS.indexOf(y.papel))
    .slice(0, 50)
    .map(u => {
      const o = { nome: u.nome, apto: u.apto, papel: u.papel, naoPerturbe: !!u.naoPerturbe };
      const b = u.bloco || blocoDe(u.apto);
      if (b) o.bloco = b;
      return o;
    });
  res.json({ q, resultados });
});

app.get('/api/historico', (req, res) => {
  // Sem apto: histórico completo, só da portaria — exige senha.
  // Com apto: o morador vê as ligações do próprio apartamento, sem senha.
  if (!req.query.apto && !exigirPainelPortaria(req, res)) return;
  let h = db.historico;
  if (req.query.apto) h = h.filter(x => x.de.apto === req.query.apto || x.para.apto === req.query.apto);
  res.json(h.slice(-50).reverse().map(sanitizarHistoricoItem));
});

app.get('/api/avisos', (req, res) => {
  const b = req.query.bloco;
  res.json(db.avisos.filter(a => !b || a.bloco === 'todos' || a.bloco === b).slice(-30).reverse());
});

app.get('/api/config', (req, res) => res.json({
  timeoutPadrao: TIMEOUT_PADRAO,
  stun: 'stun:stun.l.google.com:19302',
  iceServers: iceServers(),
  persistencia: persist.ativo() ? 'postgres' : 'arquivo',
  limiteMidiaBytes: persist.MAX_MIDIA,
  midiaExpiraDias: persist.DIAS_MIDIA,
  ...publicPortariaTel()
}));

const ctxMensagens = {
  db, exigirSenhaPortaria, exigirPainelPortaria, ehPainelPortaria, senhaPortariaOk, senhaDaReq,
  normalizarUnidade, aptoExiste, enviar, conexoes, socketsPortaria
};
anexarMensagens(app, ctxMensagens);


// 1.0.17: na mesma unidade, morador e proprietário se vêem (com telefone).
// A portaria e os outros aptos não recebem esses números (só entram em /api/me e /api/unidade/telefone).
function companheiroDe(u) {
  if (!u) return null;
  return db.usuarios.find(x => x.apto === u.apto && x.id !== u.id && x.papel !== u.papel) || null;
}
function respostaMe(u) {
  const c = companheiroDe(u);
  return {
    usuario: publico(u, { proprio: true }),
    companheiro: c ? publico(c, { proprio: true }) : null
  };
}

app.get('/api/me', (req, res) => {
  const u = moradorDaReq(req, res);
  if (!u) return;
  res.json(respostaMe(u));
});

// 1.0.16: o próprio morador (logado) troca o telefone do cadastro. A portaria e os
// outros moradores não veem e não alteram esse número. Mesma autenticação de /api/me (X-User-Id).
app.post('/api/me/telefone', (req, res) => {
  const u = moradorDaReq(req, res);
  if (!u) return;
  const telefone = soDigitos(req.body && req.body.telefone);
  if (telefone.length < 10 || telefone.length > 13) {
    return res.status(400).json({ erro: 'Telefone inválido (use DDD + número).' });
  }
  // No mesmo apto o telefone identifica quem entra (/api/entrar). Não pode repetir.
  const outro = db.usuarios.find(x => x.id !== u.id && x.apto === u.apto && x.telefone === telefone);
  if (outro) {
    return res.status(409).json({ erro: 'Este telefone já está cadastrado neste apartamento.' });
  }
  u.telefone = telefone;
  salvar();
  res.json({ ok: true, ...respostaMe(u) });
});


// 1.0.17: morador e proprietário da MESMA unidade editan/definem o telefone um do outro
// (e o próprio, se mandarem o próprio papel). Sem acesso da portaria ou de outro apto.
app.post('/api/unidade/telefone', (req, res) => {
  const u = moradorDaReq(req, res);
  if (!u) return;
  const papel = String((req.body && req.body.papel) || '').trim();
  if (!PAPEIS.includes(papel)) return res.status(400).json({ erro: 'Escolha: morador ou proprietário.' });
  const telefone = soDigitos(req.body && req.body.telefone);
  if (telefone.length < 10 || telefone.length > 13) {
    return res.status(400).json({ erro: 'Telefone inválido (use DDD + número).' });
  }
  let alvo = db.usuarios.find(x => x.apto === u.apto && x.papel === papel);
  const conflito = x => x.apto === u.apto && x.telefone === telefone && (!alvo || x.id !== alvo.id);
  if (db.usuarios.some(conflito)) {
    return res.status(409).json({ erro: 'Este telefone já está cadastrado neste apartamento.' });
  }
  if (alvo) {
    alvo.telefone = telefone;
    const nome = String((req.body && req.body.nome) || '').trim();
    if (nome.length >= 2 && alvo.id !== u.id) alvo.nome = nome;
    salvar();
    return res.json({ ok: true, ...respostaMe(u) });
  }
  if (papel === u.papel) {
    return res.status(404).json({ erro: 'Cadastro não encontrado.' });
  }
  const nome = String((req.body && req.body.nome) || '').trim();
  if (nome.length < 2) {
    return res.status(400).json({ erro: 'Informe o nome do ' + (ROTULO[papel] || papel).toLowerCase() + '.' });
  }
  alvo = { id: uid(), nome, apto: u.apto, telefone, papel, criadoEm: new Date().toISOString() };
  const bloco = blocoDe(u.apto);
  if (bloco) alvo.bloco = bloco;
  db.usuarios.push(alvo);
  salvar();
  transmitirPresenca();
  res.json({ ok: true, criado: true, ...respostaMe(u) });
});

app.post('/api/nao-perturbe', (req, res) => {
  const u = moradorDaReq(req, res);
  if (!u) return;
  const ativo = !!(req.body && req.body.ativo);
  u.naoPerturbe = ativo;
  salvar();
  socketsDoUsuario(u.id).forEach(w => enviar(w, {
    type: 'nao-perturbe', ativo, usuario: publico(u, { proprio: true })
  }));
  transmitirPresenca();
  res.json({ ok: true, naoPerturbe: ativo, usuario: publico(u, { proprio: true }) });
});

app.post('/api/portaria/telefone', (req, res) => {
  if (!exigirSenhaPortaria(req, res)) return;
  const telefone = soDigitos(req.body && req.body.telefone);
  if (telefone && (telefone.length < 10 || telefone.length > 13)) {
    return res.status(400).json({ erro: 'Telefone inválido (use DDD + número).' });
  }
  // Grava inclusive vazio: o que o painel salvou substitui PORTARIA_TELEFONE até o reinício.
  db.portariaTelefone = telefone;
  salvar();
  const payload = publicPortariaTel();
  conexoes.forEach(w => enviar(w, { type: 'portaria:telefone', ...payload }));
  transmitirPresenca();
  res.json(payload);
});

// ---------------------------------------------------------------- arquivos estáticos / PWA
app.get('/sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.set('Service-Worker-Allowed', '/');
  res.type('application/javascript').sendFile(path.join(__dirname, 'public', 'sw.js'));
});
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, f) => { if (/\.(json|html|js|css)$/.test(f)) res.set('Cache-Control', 'no-cache'); }
}));

// ---------------------------------------------------------------- roteamento de chamadas
function socketsDaPessoa(kind, userId) {
  if (kind === 'portaria') return socketsPortaria();
  return userId ? socketsDoUsuario(userId) : [];
}
function marcarOcupado(kind, userId, callId) {
  socketsDaPessoa(kind, userId).forEach(w => { w.callId = callId; });
}
function limparOcupado(kind, userId, callId) {
  socketsDaPessoa(kind, userId).forEach(w => { if (w.callId === callId) w.callId = null; });
}

// Ocupado é por PESSOA em chamada ativa (ou já tocando), não por socket.
// O serviço em segundo plano (1.0.9+) mantém um WebSocket extra sem callId;
// se olhássemos só o socket "livre", a ligação tocaria de novo no ocupado.
function pessoaEmChamada(perna, chamadaAtual) {
  for (const c of chamadas.values()) {
    if (c === chamadaAtual || c.estado === 'fim') continue;
    if (perna.portaria) {
      if (c.chamador.tipo === 'portaria') return true;
      if (c.alvo.tipo === 'portaria') return true;
    } else if (perna.userId) {
      if (c.chamador.userId === perna.userId) return true;
      if (c.estado === 'ativa' && c.calleeWs && c.calleeWs.userId === perna.userId) return true;
      if (c.estado === 'tocando') {
        const p = c.pernas[c.idx];
        if (p && !p.portaria && p.userId === perna.userId) return true;
      }
    }
  }
  return false;
}

function montarPernas(alvo, chamador) {
  if (alvo.tipo === 'portaria') return [{ portaria: true, nome: 'Portaria', papel: 'porteiro', rotulo: 'Portaria' }];
  return db.usuarios
    .filter(u => u.apto === alvo.apto && u.id !== chamador.userId)
    .sort((a, b) => PAPEIS.indexOf(a.papel) - PAPEIS.indexOf(b.papel)) // 1º morador, 2º proprietário
    .map(u => ({
      userId: u.id, nome: u.nome, papel: u.papel,
      rotulo: ROTULO[u.papel] || u.papel,
      naoPerturbe: !!u.naoPerturbe
    }));
}

function iniciarChamada(ws, msg) {
  if (ws.callId) return enviar(ws, { type: 'erro', texto: 'Você já está em uma chamada.' });
  const alvo = msg.alvo || {};
  if (alvo.tipo === 'portaria' && ws.kind === 'portaria') return enviar(ws, { type: 'erro', texto: 'A portaria não pode ligar para si mesma.' });
  if (alvo.tipo === 'apto' && !aptoExiste(alvo.apto)) return enviar(ws, { type: 'erro', texto: 'Apartamento inexistente.' });
  if (!['apto', 'portaria'].includes(alvo.tipo)) return enviar(ws, { type: 'erro', texto: 'Destino inválido.' });
  const timeoutSeg = Math.min(120, Math.max(3, Number(msg.timeout) || TIMEOUT_PADRAO));
  const chamador = ws.kind === 'portaria'
    ? { tipo: 'portaria', nome: ws.nome || 'Portaria', apto: null, userId: null }
    : { tipo: 'morador', nome: ws.usuario.nome, apto: ws.usuario.apto, userId: ws.userId };
  const candidatos = montarPernas(alvo, chamador);
  const bloqueados = candidatos.filter(p => p.naoPerturbe);
  const pernas = candidatos.filter(p => !p.naoPerturbe);
  const c = {
    id: uid(), ws, chamador, alvo, timeoutSeg, estado: 'tocando',
    pernas, idx: -1, pendentes: new Set(), timer: null,
    calleeWs: null, inicio: Date.now(), atendidaEm: null, tentativas: [],
    bloqueadosNaoPerturbe: bloqueados
  };
  chamadas.set(c.id, c);
  marcarOcupado(ws.kind, ws.userId, c.id);
  enviar(ws, { type: 'call:started', callId: c.id, timeoutSeg });
  if (candidatos.length && !pernas.length) return finalizar(c, 'nao_perturbe');
  proximaPerna(c);
}

function msgIncoming(c, perna) {
  return {
    type: 'call:incoming', callId: c.id, timeoutSeg: c.timeoutSeg,
    de: { nome: c.chamador.nome, apto: c.chamador.apto, tipo: c.chamador.tipo },
    perna: { papel: perna.papel, indice: c.idx + 1, total: c.pernas.length }
  };
}

// Aparelho que conecta DURANTE o toque (ex.: o app abriu pela notificação de chamada
// que o serviço em segundo plano mostrou) também recebe a chamada em andamento.
// 1.0.14: estatísticas de mídia que o app manda no fim da chamada (só log, para diagnosticar
// "a voz some e volta": caminho direto/TURN, UDP/TCP, perda, áudio ocultado, quedas do ICE).
function numStat(v, casas = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const f = Math.pow(10, casas);
  return Math.round(n * f) / f;
}
function fmtStat(v, casas, sufixo = '') {
  const n = numStat(v, casas);
  return n == null ? '?' : n + sufixo;
}
function txtStat(v) {
  const t = String(v == null ? '' : v).replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 16);
  return t || '?';
}
function logStatsChamada(ws, msg) {
  const st = msg && typeof msg.stats === 'object' && msg.stats ? msg.stats : {};
  const id = txtStat(msg.callId);
  const partes = [
    'caminho=' + txtStat(st.local) + '/' + txtStat(st.protocolo) + (st.relayProtocolo ? '(' + txtStat(st.relayProtocolo) + ')' : '') + '>' + txtStat(st.remoto),
    'perdaRecebida=' + fmtStat(st.perdaPct, 1, '%'),
    'ocultado=' + fmtStat(st.ocultadoPct, 1, '%'),
    'perdaEnviada=' + fmtStat(st.perdaRemotaPct, 1, '%'),
    'jitter=' + fmtStat(st.jitterMs, 0, 'ms'),
    'rtt=' + fmtStat(st.rttMs, 0, 'ms'),
    'buracos=' + fmtStat(st.buracos, 0),
    'micMudo=' + fmtStat(st.micSilencioso, 0),
    'quedasIce=' + fmtStat(st.quedas, 0),
    'reinicios=' + fmtStat(st.reinicios, 0),
    'dur=' + fmtStat(st.duracao, 0, 's'),
    'vivaVoz=' + (st.vivaVoz === true ? 'sim' : st.vivaVoz === false ? 'nao' : '?'),
    'tela=' + txtStat(st.tela)
  ];
  console.log('[rtc] ' + id + ' ' + rotuloWs(ws) + ' ' + partes.join(' '));
}

function reentregarChamadas(ws) {
  chamadas.forEach(c => {
    if (c.estado !== 'tocando' || !c.pendentes || c.pendentes.size === 0) return;
    const perna = c.pernas[c.idx];
    if (!perna || ws === c.ws || ws.callId || c.pendentes.has(ws)) return;
    const alvo = perna.portaria ? ws.kind === 'portaria' : (ws.kind === 'morador' && ws.userId === perna.userId);
    if (!alvo) return;
    c.pendentes.add(ws);
    enviar(ws, msgIncoming(c, perna));
  });
}

function proximaPerna(c) {
  if (c.estado !== 'tocando') return;
  c.idx++;
  if (c.idx >= c.pernas.length) {
    const tent = c.tentativas || [];
    const soOcupado = tent.length > 0
      && tent.some(t => t.resultado === 'ocupado')
      && tent.every(t => t.resultado === 'ocupado' || t.resultado === 'offline');
    const motivo = soOcupado ? 'ocupado' : (c.pernas.length === 0 ? 'sem_cadastro' : 'ninguem_disponivel');
    console.log('[chamada] ' + c.id + ' ' + motivo + ' alvo=' + (c.alvo.apto || c.alvo.tipo));
    return finalizar(c, soOcupado ? 'ocupado' : 'indisponivel');
  }
  const perna = c.pernas[c.idx];
  const todos = perna.portaria ? socketsPortaria() : socketsDoUsuario(perna.userId);
  const livres = todos.filter(w => !w.callId && w !== c.ws);
  const tentativa = { papel: perna.papel, nome: perna.nome, resultado: null };
  c.tentativas.push(tentativa);
  if (pessoaEmChamada(perna, c)) {
    tentativa.resultado = 'ocupado';
    const fimFila = c.idx + 1 >= c.pernas.length;
    enviar(c.ws, { type: 'call:status', texto: 'Linha ocupada' + (fimFila ? '' : '. Tentando o próximo…'), tentativa: c.idx + 1, total: c.pernas.length, ocupado: true });
    return proximaPerna(c);
  }
  if (!livres.length) {
    if (!todos.length && !c.rechecagem) {
      c.rechecagem = true;
      c.tentativas.pop();
      c.idx--;
      enviar(c.ws, { type: 'call:status', texto: `Aguardando ${perna.rotulo} ficar online…`, tentativa: Math.max(1, c.idx + 1), total: c.pernas.length });
      c.timer = setTimeout(() => proximaPerna(c), 2500);
      return;
    }
    tentativa.resultado = 'offline';
    const fimFila = c.idx + 1 >= c.pernas.length;
    const dica = perna.portaria
      ? 'Portaria está offline. Abra o app ou o painel da portaria e deixe a notificação “Interfone conectado” visível.'
      : `${perna.rotulo} está offline (app fechado ou sem conexão).`;
    enviar(c.ws, { type: 'call:status', texto: dica + (fimFila ? '' : ' Tentando o próximo número…'), tentativa: c.idx + 1, total: c.pernas.length });
    return proximaPerna(c);
  }
  c.rechecagem = false;
  c.pendentes = new Set(livres);
  livres.forEach(w => enviar(w, msgIncoming(c, perna)));
  enviar(c.ws, { type: 'call:status', texto: `Chamando ${perna.rotulo}…`, tentativa: c.idx + 1, total: c.pernas.length, tocando: true });
  c.timer = setTimeout(() => {
    tentativa.resultado = 'sem_resposta';
    c.pendentes.forEach(w => enviar(w, { type: 'call:cancel', callId: c.id, motivo: 'timeout' }));
    c.pendentes.clear();
    enviar(c.ws, { type: 'call:status', texto: `${perna.rotulo} não atendeu.${c.idx + 1 < c.pernas.length ? ' Tentando o próximo número…' : ''}`, tentativa: c.idx + 1, total: c.pernas.length });
    proximaPerna(c);
  }, c.timeoutSeg * 1000);
}

function atender(ws, msg) {
  const c = chamadas.get(msg.callId);
  if (!c || c.estado !== 'tocando' || !c.pendentes.has(ws)) return enviar(ws, { type: 'call:cancel', callId: msg.callId, motivo: 'indisponivel' });
  clearTimeout(c.timer);
  const perna = c.pernas[c.idx];
  c.tentativas[c.idx].resultado = 'atendida';
  c.estado = 'ativa';
  c.calleeWs = ws;
  c.atendidaEm = Date.now();
  c.pendentes.forEach(w => { if (w !== ws) enviar(w, { type: 'call:cancel', callId: c.id, motivo: 'atendida_em_outro' }); });
  c.pendentes.clear();
  marcarOcupado(ws.kind, ws.userId, c.id);
  const por = { nome: ws.kind === 'portaria' ? (ws.nome || 'Portaria') : ws.usuario.nome, papel: perna.papel };
  c.atendidaPor = por;
  enviar(c.ws, { type: 'call:answered', callId: c.id, por });
  enviar(ws, { type: 'call:connected', callId: c.id });
}

function recusar(ws, msg) {
  const c = chamadas.get(msg.callId);
  if (!c || c.estado !== 'tocando' || !c.pendentes.has(ws)) return;
  c.pendentes.delete(ws);
  if (c.pendentes.size) return; // outros aparelhos/porteiros ainda tocando
  clearTimeout(c.timer);
  const perna = c.pernas[c.idx];
  c.tentativas[c.idx].resultado = 'recusada';
  enviar(c.ws, { type: 'call:status', texto: `${perna.rotulo} recusou.${c.idx + 1 < c.pernas.length ? ' Tentando o próximo número…' : ''}`, tentativa: c.idx + 1, total: c.pernas.length });
  proximaPerna(c);
}

function desligar(ws, motivoSocketFechado) {
  const c = chamadas.get(ws.callId);
  if (!c) return;
  if (c.estado === 'tocando') {
    if (ws === c.ws) { // chamador cancelou
      clearTimeout(c.timer);
      if (c.tentativas[c.idx] && !c.tentativas[c.idx].resultado) c.tentativas[c.idx].resultado = 'cancelada';
      c.pendentes.forEach(w => enviar(w, { type: 'call:cancel', callId: c.id, motivo: 'cancelada' }));
      c.pendentes.clear();
      finalizar(c, 'cancelada');
    }
    return;
  }
  finalizar(c, 'encerrada', ws);
}

function finalizar(c, resultado, quem) {
  if (c.estado === 'fim') return;
  clearTimeout(c.timer);
  const eraAtiva = c.estado === 'ativa';
  c.estado = 'fim';
  const duracaoSeg = eraAtiva ? Math.round((Date.now() - c.atendidaEm) / 1000) : 0;
  const tent = c.tentativas || [];
  const tocou = tent.some(x => x.resultado === 'sem_resposta' || x.resultado === 'recusada' || x.resultado === 'ocupado');
  const texto = resultado === 'ocupado'
    ? 'Linha ocupada'
    : resultado === 'nao_perturbe'
    ? mensagemNaoPerturbe(c.bloqueadosNaoPerturbe)
    : resultado === 'indisponivel'
    ? (c.alvo.tipo === 'portaria'
        ? (tocou
            ? 'Portaria indisponível (ninguém atendeu no painel).'
            : 'Portaria indisponível (o painel não está online). Abra o Interfone na portaria e deixe a notificação “Interfone conectado” visível.')
        : (tocou
            ? 'Apto indisponível (ninguém atendeu).'
            : 'Apto indisponível (ninguém online neste apartamento).'))
    : resultado === 'cancelada' ? 'Chamada cancelada' : 'Chamada encerrada';
  const entrada = {
    id: c.id, em: new Date(c.inicio).toISOString(),
    de: { tipo: c.chamador.tipo, nome: c.chamador.nome, apto: c.chamador.apto },
    para: { tipo: c.alvo.tipo, apto: c.alvo.apto || null },
    tentativas: sanitizarTentativas(c.tentativas),
    resultado: resultado === 'encerrada' ? 'atendida' : resultado,
    atendidaPor: c.atendidaPor || null,
    fallback: c.tentativas.length > 1,
    duracaoSeg
  };
  const origem = c.chamador.tipo === 'portaria' ? 'portaria' : ('apto ' + (c.chamador.apto || '?'));
  const dest = c.alvo.tipo === 'portaria' ? 'portaria' : ('apto ' + (c.alvo.apto || '?'));
  const motivos = (c.tentativas || []).map(t => (t.nome || t.papel || '?') + ':' + (t.resultado || '?')).join(', ');
  console.log('[chamada] ' + c.id + ' ' + origem + ' -> ' + dest + ' resultado=' + entrada.resultado + ' duracao=' + duracaoSeg + 's tentativas=[' + motivos + ']');
  db.historico.push(entrada);
  if (db.historico.length > 500) db.historico.shift();
  salvar();
  limparOcupado(c.chamador.tipo, c.chamador.userId, c.id);
  if (c.calleeWs) limparOcupado(c.calleeWs.kind, c.calleeWs.userId, c.id);
  [c.ws, c.calleeWs].forEach(w => {
    if (!w) return;
    w.callId = null;
    if (w !== quem) enviar(w, { type: 'call:ended', callId: c.id, motivo: resultado, texto });
  });
  if (quem) enviar(quem, { type: 'call:ended', callId: c.id, motivo: resultado, texto, proprio: true });
  chamadas.delete(c.id);
  const entradaPublica = sanitizarHistoricoItem(entrada);
  socketsPortaria().forEach(w => enviar(w, { type: 'historico:novo', entrada: entradaPublica }));
  conexoes.forEach(w => { if (w.kind === 'morador' && w.usuario && [c.chamador.apto, c.alvo.apto].includes(w.usuario.apto)) enviar(w, { type: 'historico:novo', entrada: entradaPublica }); });
}

function aviso(ws, msg) {
  const texto = String(msg.texto || '').trim().slice(0, 300);
  if (!texto) return;
  let bloco = msg.bloco || 'todos';
  if (ws.kind === 'morador') bloco = ws.usuario.bloco || 'todos'; // sem bloco, avisa o condomínio inteiro
  const a = {
    id: uid(), em: new Date().toISOString(), bloco, texto,
    de: ws.kind === 'portaria' ? { nome: ws.nome || 'Portaria', tipo: 'portaria' } : { nome: ws.usuario.nome, apto: ws.usuario.apto, tipo: 'morador' }
  };
  db.avisos.push(a);
  if (db.avisos.length > 200) db.avisos.shift();
  salvar();
  conexoes.forEach(w => {
    if (w.kind === 'portaria' || bloco === 'todos' || (w.usuario && w.usuario.bloco === bloco)) enviar(w, { type: 'aviso', aviso: a });
  });
}

// ---------------------------------------------------------------- WebSocket
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', ws => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', raw => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    ws.isAlive = true; // qualquer mensagem prova que a conexão está viva
    if (msg.type === 'hello') {
      if (msg.kind === 'portaria') {
        // Senha opcional: apps antigos ainda enviam. Sem senha, o painel abre normalmente.
        if (msg.senha != null && String(msg.senha).trim() !== '' && !senhaPortariaOk(msg.senha)) {
          return enviar(ws, { type: 'erro', codigo: 'senha_invalida', texto: 'Senha incorreta' });
        }
        ws.kind = 'portaria'; ws.nome = String(msg.nome || 'Portaria').slice(0, 40);
      } else {
        const u = db.usuarios.find(x => x.id === msg.userId);
        if (!u) return enviar(ws, { type: 'erro', codigo: 'usuario_invalido', texto: 'Cadastro não encontrado. Entre novamente.' });
        ws.kind = 'morador'; ws.userId = u.id; ws.usuario = u;
      }
      // origem: 'app' (tela), 'servico' (segundo plano do Android) ou 'web'. Só diagnóstico/log.
      ws.origem = ORIGENS.has(String(msg.origem)) ? String(msg.origem) : 'antigo';
      // 1.0.14: o serviço diz quem o ligou ('app' = tela/desenvolvedor, 'sistema' = boot/religamento) e a versão.
      ws.inicio = /^[a-z]{2,12}$/.test(String(msg.inicio || '')) ? String(msg.inicio) : '';
      ws.versao = /^[0-9.+]{1,16}$/.test(String(msg.versao || '')) ? String(msg.versao) : '';
      ws.conectouEm = Date.now();
      conexoes.add(ws);
      ws.falhasPing = 0;
      console.log('[ws] conectou ' + rotuloWs(ws) + (ws.inicio ? ' inicio=' + ws.inicio : '') + (ws.versao ? ' v' + ws.versao : ''));
      const payloadHello = { type: 'hello:ok', timeoutPadrao: TIMEOUT_PADRAO, iceServers: iceServers(), origem: ws.origem };
      enviar(ws, payloadHello);
      reentregarChamadas(ws);
      transmitirPresenca();
      if (ctxMensagens.naoLidasPara) {
        ctxMensagens.naoLidasPara(ws).then(n => {
          enviar(ws, { type: 'mensagem:nao-lidas', total: n.total, porApto: n.porApto || {} });
        }).catch(e => console.error('nao-lidas hello:', e.message));
      }
      return;
    }
    if (!conexoes.has(ws)) return;
    switch (msg.type) {
      case 'call:start': return iniciarChamada(ws, msg);
      case 'call:answer': return atender(ws, msg);
      case 'call:decline': return recusar(ws, msg);
      case 'call:hangup': return desligar(ws);
      case 'rtc': {
        const c = chamadas.get(msg.callId);
        if (!c || c.estado !== 'ativa') return;
        const destino = ws === c.ws ? c.calleeWs : ws === c.calleeWs ? c.ws : null;
        return enviar(destino, { type: 'rtc', callId: c.id, data: msg.data });
      }
      case 'aviso': return aviso(ws, msg);
      case 'call:stats': return logStatsChamada(ws, msg);
      case 'ping':
        ws.isAlive = true;
        ws.falhasPing = 0;
        return enviar(ws, { type: 'pong', t: Date.now() });
    }
  });
  ws.on('close', (codigo, motivo) => {
    if (!conexoes.has(ws)) return;
    // Código de fechamento: 1000/1001/1005 = o app fechou (nossa lógica ou o sistema encerrando
    // o isolate com educação); 1006 = conexão cortada sem aviso (processo morto, rede caiu).
    const vida = ws.conectouEm ? Math.round((Date.now() - ws.conectouEm) / 1000) : null;
    console.log('[ws] saiu ' + rotuloWs(ws) + ' codigo=' + codigo + (motivo && motivo.length ? ' motivo=' + String(motivo).slice(0, 60) : '') + (vida != null ? ' vida=' + vida + 's' : '') + (ws.derrubadoPorPing ? ' (sem resposta ao ping)' : ''));
    // Se estava tocando como destinatário, trata como "fora do ar"
    chamadas.forEach(c => {
      if (c.estado === 'tocando' && c.pendentes.has(ws)) {
        c.pendentes.delete(ws);
        if (!c.pendentes.size) { clearTimeout(c.timer); c.tentativas[c.idx].resultado = 'offline'; proximaPerna(c); }
      }
    });
    desligar(ws);
    conexoes.delete(ws);
    transmitirPresenca();
  });
});

// Janela de conexão zumbi: ping a cada PING_SEG (15 s) e derruba após 2 falhas (~30 s;
// antes 25 s × 2 ≈ 75 s). Derrubada, a chamada passa para o próximo aparelho/número.
const PING_SEG = Math.max(5, Number(process.env.PING_SEG || 15));
setInterval(() => wss.clients.forEach(w => {
  if (!w.isAlive) {
    w.falhasPing = (w.falhasPing || 0) + 1;
    if (w.falhasPing >= 2) {
      console.log('[ws] timeout ' + rotuloWs(w));
      w.derrubadoPorPing = true;
      return w.terminate();
    }
  } else {
    w.falhasPing = 0;
  }
  w.isAlive = false;
  try { w.ping(); } catch {}
}), PING_SEG * 1000);

async function main() {
  await iniciarPersistencia();
  server.listen(PORT, () => {
    console.log(`\n  Interfone Condomínio rodando em http://localhost:${PORT}`);
    console.log(`    Morador:  http://localhost:${PORT}/morador/`);
    console.log(`    Portaria: http://localhost:${PORT}/portaria/`);
    console.log(`    Persistência: ${persist.ativo() ? 'Postgres' : 'data.json (volátil no plano free)'}`);
    console.log(`    Tempo por número: ${TIMEOUT_PADRAO}s (use ?timeout=10 na URL para encurtar)\n`);
  });
}
main().catch(err => {
  console.error('Falha ao iniciar:', err);
  process.exit(1);
});
