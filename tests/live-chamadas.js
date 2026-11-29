#!/usr/bin/env node
// Teste ao vivo no servidor Render: sinalização (formato exato do app) e, se possível, mídia via TURN (relay).
// Uso: node tests/live-chamadas.js
// Limpa os cadastros de teste ao final (não mexe no apto 539 / Paulo).

const WebSocket = require('ws');
const BASE = process.env.INTERFONE_URL || 'https://interfone-condominio-t64y.onrender.com';
const WS_URL = BASE.replace(/^http/, 'ws') + '/ws';
const SENHA = process.env.PORTARIA_SENHA || '365';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';

let ok = 0, falhas = 0;
const check = (c, m) => { c ? ok++ : falhas++; console.log(c ? '  ✔' : '  ✘ FALHOU:', m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function http(path, { method = 'GET', body, senha, headers: extra, userId } = {}) {
  const headers = { 'Content-Type': 'application/json', ...(extra || {}) };
  if (senha) headers['X-Portaria-Senha'] = senha;
  if (userId) headers['X-User-Id'] = userId;
  const r = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { _raw: text }; }
  return { status: r.status, json };
}

async function acordar() {
  const t0 = Date.now();
  for (let i = 0; i < 20; i++) {
    try {
      const r = await http('/api/config');
      if (r.status === 200 && r.json) {
        console.log(`Servidor acordou em ${((Date.now() - t0) / 1000).toFixed(1)}s (persistencia=${r.json.persistencia})`);
        return r.json;
      }
    } catch (e) {
      console.log('  aguardando servidor…', e.message);
    }
    await sleep(4000);
  }
  throw new Error('Servidor não respondeu a /api/config');
}

class Cliente {
  constructor(hello, nome) {
    this.nome = nome;
    this.helloPayload = hello;
    this.msgs = [];
    this.callId = null;
    this.autoAtender = false;
    this.iceServers = [];
    this.ws = new WebSocket(WS_URL);
    this.aberto = new Promise((res, rej) => {
      this.ws.on('open', res);
      this.ws.on('error', rej);
    });
    this.hello = new Promise((res, rej) => {
      this.resolveHello = res;
      this.rejectHello = rej;
      setTimeout(() => rej(new Error(this.nome + ': timeout no hello')), 20000);
    });
    this.ws.on('message', d => this.onMsg(JSON.parse(d.toString())));
    this.ws.on('close', () => { this.fechou = true; });
  }
  async conectar() {
    await this.aberto;
    this.enviar({ type: 'hello', ...this.helloPayload });
    return this.hello;
  }
  enviar(o) { this.ws.send(JSON.stringify(o)); }
  onMsg(m) {
    this.msgs.push(m);
    if (m.type === 'hello:ok') {
      if (Array.isArray(m.iceServers)) this.iceServers = m.iceServers;
      this.resolveHello(m);
    }
    if (m.type === 'erro' && !this._helloOk) this.rejectHello(new Error(this.nome + ': ' + (m.texto || m.codigo)));
    if (m.type === 'hello:ok') this._helloOk = true;
    if (m.type === 'call:started' || m.type === 'call:incoming') this.callId = m.callId;
    if (m.type === 'call:incoming' && this.autoAtender) {
      this.enviar({ type: 'call:answer', callId: m.callId });
    }
  }
  tem(tipo, f = () => true) { return this.msgs.find(m => m.type === tipo && f(m)); }
  async esperar(tipo, f, ms = 15000) {
    const t = Date.now();
    while (Date.now() - t < ms) {
      const m = this.tem(tipo, f);
      if (m) return m;
      await sleep(50);
    }
    throw new Error(`${this.nome}: timeout esperando ${tipo}`);
  }
  limparMsgs() { this.msgs = []; this.callId = null; }
  fechar() { try { this.ws.close(); } catch {} }
}

async function cenarioSinalizacao(nome, chamador, alvoCliente, alvo) {
  console.log('\n' + nome);
  chamador.limparMsgs();
  alvoCliente.limparMsgs();
  alvoCliente.autoAtender = true;
  chamador.enviar({ type: 'call:start', alvo, timeout: 8 });
  const started = await chamador.esperar('call:started');
  check(!!started.callId, `${nome}: call:started (id ${started.callId})`);
  const incoming = await alvoCliente.esperar('call:incoming');
  check(incoming.callId === started.callId, `${nome}: call:incoming no destino com o mesmo callId`);
  check(!!incoming.de, `${nome}: incoming traz origem`);
  const answered = await chamador.esperar('call:answered');
  check(!!answered, `${nome}: call:answered chegou no chamador`);
  const connected = await alvoCliente.esperar('call:connected');
  check(!!connected, `${nome}: call:connected chegou no destino`);

  // Relé de sinalização no formato do app: { type:'rtc', callId, data:{ sdp } } e { data:{ candidate } }
  const oferta = { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\n' };
  chamador.enviar({ type: 'rtc', callId: started.callId, data: { sdp: oferta } });
  const rtcOferta = await alvoCliente.esperar('rtc', m => m.data && m.data.sdp && m.data.sdp.type === 'offer');
  check(!!rtcOferta, `${nome}: oferta SDP retransmitida`);

  const resposta = { type: 'answer', sdp: 'v=0\r\no=- 2 1 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\n' };
  alvoCliente.enviar({ type: 'rtc', callId: started.callId, data: { sdp: resposta } });
  const rtcResp = await chamador.esperar('rtc', m => m.data && m.data.sdp && m.data.sdp.type === 'answer');
  check(!!rtcResp, `${nome}: resposta SDP retransmitida`);

  const cand = { candidate: 'candidate:1 1 UDP 12345 1.2.3.4 9 typ host', sdpMid: '0', sdpMLineIndex: 0 };
  chamador.enviar({ type: 'rtc', callId: started.callId, data: { candidate: cand } });
  const rtcIce = await alvoCliente.esperar('rtc', m => m.data && m.data.candidate);
  check(!!rtcIce, `${nome}: candidato ICE retransmitido`);

  chamador.enviar({ type: 'call:hangup', callId: started.callId });
  const fimA = await alvoCliente.esperar('call:ended');
  const fimB = await chamador.esperar('call:ended');
  check(!!fimA && !!fimB, `${nome}: call:ended nos dois lados`);
  alvoCliente.autoAtender = false;
}

async function testePing(cli) {
  console.log('\nPing/pong de aplicação');
  cli.limparMsgs();
  cli.enviar({ type: 'ping' });
  try {
    const pong = await cli.esperar('pong', () => true, 5000);
    check(!!pong, 'servidor responde pong ao ping JSON do app');
  } catch {
    check(false, 'servidor responde pong ao ping JSON do app (ainda não implantado ou falhou)');
  }
}

async function testeTurnPuppeteer(iceServers) {
  console.log('\nTURN (Chrome headless, iceTransportPolicy=relay)');
  let puppeteer;
  try { puppeteer = require('puppeteer-core'); }
  catch (e) {
    check(false, 'puppeteer-core não instalado: ' + e.message);
    return { gather: false, media: false, detalhe: 'sem puppeteer' };
  }
  const fs = require('fs');
  if (!fs.existsSync(CHROME)) {
    check(false, 'Chrome não encontrado em ' + CHROME);
    return { gather: false, media: false, detalhe: 'sem chrome' };
  }

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });

  const resultado = { gather: false, media: false, detalhe: '', candidatos: [], iceA: '', iceB: '' };
  try {
    const page = await browser.newPage();
    page.on('console', msg => {
      const t = msg.text();
      if (t.startsWith('[turn]')) console.log('  ', t);
    });
    await page.goto('about:blank');
    const gather = await page.evaluate(async (iceServers) => {
      const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: 'relay' });
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        stream.getTracks().forEach(t => pc.addTrack(t, stream));
      } catch (e) {
        pc.addTransceiver('audio', { direction: 'sendrecv' });
      }
      const cands = [];
      const done = new Promise(res => {
        pc.onicecandidate = ev => { if (ev.candidate) cands.push(ev.candidate.toJSON()); };
        pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') res(); };
        setTimeout(res, 12000);
      });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await done;
      const tipos = {};
      for (const c of cands) {
        const typ = ((c.candidate || '').match(/ typ (\w+)/) || [])[1] || 'other';
        tipos[typ] = (tipos[typ] || 0) + 1;
      }
      pc.close();
      return { count: cands.length, tipos, sample: cands.slice(0, 3) };
    }, iceServers);

    console.log('  candidatos (relay only):', gather.count, gather.tipos);
    resultado.candidatos = gather;
    resultado.gather = gather.count > 0 && (gather.tipos.relay || 0) > 0;
    check(resultado.gather, `coleta de candidatos TURN relay (${gather.count} candidatos, tipos=${JSON.stringify(gather.tipos)})`);

    if (!resultado.gather) {
      resultado.detalhe = 'Open Relay não devolveu candidato relay. TURN está morto ou inacessível desta rede.';
      return resultado;
    }

    // Dois peers no mesmo Chrome, sinalização local, só TURN — prova alocação + conectividade.
    const media = await page.evaluate(async (iceServers) => {
      function ligar(a, b) {
        a.onicecandidate = ev => { if (ev.candidate) b.addIceCandidate(ev.candidate).catch(() => {}); };
        b.onicecandidate = ev => { if (ev.candidate) a.addIceCandidate(ev.candidate).catch(() => {}); };
      }
      const cfg = { iceServers, iceTransportPolicy: 'relay' };
      const a = new RTCPeerConnection(cfg);
      const b = new RTCPeerConnection(cfg);
      ligar(a, b);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        stream.getTracks().forEach(t => a.addTrack(t, stream));
      } catch {
        a.addTransceiver('audio', { direction: 'sendrecv' });
      }
      b.addTransceiver('audio', { direction: 'sendrecv' });
      const estado = { aIce: a.iceConnectionState, bIce: b.iceConnectionState, aConn: a.connectionState, bConn: b.connectionState };
      a.oniceconnectionstatechange = () => { estado.aIce = a.iceConnectionState; };
      b.oniceconnectionstatechange = () => { estado.bIce = b.iceConnectionState; };
      a.onconnectionstatechange = () => { estado.aConn = a.connectionState; };
      b.onconnectionstatechange = () => { estado.bConn = b.connectionState; };
      const offer = await a.createOffer();
      await a.setLocalDescription(offer);
      await b.setRemoteDescription(offer);
      const answer = await b.createAnswer();
      await b.setLocalDescription(answer);
      await a.setRemoteDescription(answer);
      const t0 = Date.now();
      while (Date.now() - t0 < 20000) {
        if (['connected', 'completed'].includes(a.iceConnectionState) && ['connected', 'completed'].includes(b.iceConnectionState)) break;
        if (a.iceConnectionState === 'failed' && b.iceConnectionState === 'failed') break;
        await new Promise(r => setTimeout(r, 200));
      }
      const out = { ...estado, ms: Date.now() - t0 };
      a.close(); b.close();
      return out;
    }, iceServers);

    resultado.iceA = media.aIce;
    resultado.iceB = media.bIce;
    resultado.media = ['connected', 'completed'].includes(media.aIce) || ['connected', 'completed'].includes(media.aConn);
    check(resultado.media, `pares WebRTC via TURN: ice A=${media.aIce} B=${media.bIce} conn A=${media.aConn} B=${media.bConn} (${media.ms}ms)`);
    resultado.detalhe = JSON.stringify(media);
    return resultado;
  } catch (e) {
    check(false, 'teste TURN lançou erro: ' + e.message);
    resultado.detalhe = e.message;
    return resultado;
  } finally {
    await browser.close().catch(() => {});
  }
}

(async () => {
  const idsLimpeza = [];
  const nomesLimpeza = ['Teste Chamada 601', 'Teste Chamada 116', 'Teste Chamada 601 Prop'];
  const telsLimpeza = ['21988886001', '21988881116', '21988886002'];
  const clientes = [];
  let turnResult = null;
  try {
    const cfg = await acordar();
    check(cfg.persistencia === 'postgres', 'persistencia=postgres no /api/config');
    check(Array.isArray(cfg.iceServers) && cfg.iceServers.some(s => String(s.urls || '').startsWith('turn:')), `iceServers inclui TURN (${(cfg.iceServers || []).length} entradas)`);

    const r1 = await http('/api/registrar', { method: 'POST', body: { nome: 'Teste Chamada 601', apto: '601', telefone: '21988886001', papel: 'morador' } });
    const r2 = await http('/api/registrar', { method: 'POST', body: { nome: 'Teste Chamada 116', apto: '116', telefone: '21988881116', papel: 'morador' } });
    check(!!(r1.json.usuario && r2.json.usuario), `cadastro dos aptos de teste 601 e 116 (status ${r1.status}/${r2.status})`);
    if (r1.json.usuario) idsLimpeza.push(r1.json.usuario.id);
    if (r2.json.usuario) idsLimpeza.push(r2.json.usuario.id);

    const portaria = new Cliente({ kind: 'portaria', nome: 'Teste Portaria Live', senha: SENHA }, 'portaria');
    const morador601 = new Cliente({ kind: 'morador', userId: r1.json.usuario.id }, 'morador-601');
    const morador116 = new Cliente({ kind: 'morador', userId: r2.json.usuario.id }, 'morador-116');
    clientes.push(portaria, morador601, morador116);
    await Promise.all([portaria.conectar(), morador601.conectar(), morador116.conectar()]);
    check(true, 'hello:ok da portaria e dos dois moradores');

    await testePing(portaria);

    await cenarioSinalizacao('A) Portaria → morador 601', portaria, morador601, { tipo: 'apto', apto: '601' });
    await cenarioSinalizacao('B) Morador 601 → portaria', morador601, portaria, { tipo: 'portaria' });
    await cenarioSinalizacao('C) Morador 601 → morador 116 (apto a apto)', morador601, morador116, { tipo: 'apto', apto: '116' });

    // ---- privacidade do telefone e Não perturbe ----
    const tel601 = '21988886001', tel116 = '21988881116', tel601p = '21988886002';
    const proibidos = [tel601, tel116, tel601p, '••••6001', '••••1116', '••••6002', '98888-6001', '98888-1116', '98888-6002'];
    const contemProibido = obj => {
      const t = JSON.stringify(obj);
      return proibidos.filter(p => t.includes(p));
    };
    check(!!(r1.json.usuario && (r1.json.usuario.telefone || '').toString().replace(/\D/g, '').endsWith('6001')), 'resposta de cadastro devolve o próprio telefone (só para a pessoa)');
    const contatos = await http('/api/contatos');
    const vazou = contemProibido(contatos.json);
    check(vazou.length === 0, 'GET /api/contatos não devolve telefone de morador (vazou=' + JSON.stringify(vazou) + ')');
    check(!!(contatos.json.portariaTelefone || contatos.json.portariaTelefoneDigitos), 'telefone da portaria permanece no /api/contatos');

    const rProp = await http('/api/registrar', { method: 'POST', body: { nome: 'Teste Chamada 601 Prop', apto: '601', telefone: tel601p, papel: 'proprietario' } });
    check(!!rProp.json.usuario, 'cadastro do proprietário de teste no 601');
    if (rProp.json.usuario) idsLimpeza.push(rProp.json.usuario.id);
    const prop601 = new Cliente({ kind: 'morador', userId: rProp.json.usuario.id }, 'prop-601');
    clientes.push(prop601);
    await prop601.conectar();

    const np1 = await http('/api/nao-perturbe', { method: 'POST', userId: r1.json.usuario.id, body: { ativo: true, userId: r1.json.usuario.id } });
    check(np1.status === 200 && np1.json.naoPerturbe === true, 'Não perturbe ligado no morador 601');

    const antesMor = morador601.msgs.length, antesProp = prop601.msgs.length;
    portaria.enviar({ type: 'call:start', alvo: { tipo: 'apto', apto: '601' }, timeout: 8 });
    await sleep(1500);
    const incMor = morador601.msgs.slice(antesMor).find(m => m.type === 'call:incoming');
    const incProp = prop601.msgs.slice(antesProp).find(m => m.type === 'call:incoming');
    check(!incMor, 'D) morador 601 em Não perturbe não recebe a chamada');
    check(!!incProp, 'D) proprietário 601 (sem DND) recebe a chamada');
    if (incProp) prop601.enviar({ type: 'call:decline', callId: incProp.callId });
    await sleep(500);

    await http('/api/nao-perturbe', { method: 'POST', userId: rProp.json.usuario.id, body: { ativo: true, userId: rProp.json.usuario.id } });
    const antesPort2 = portaria.msgs.length;
    const antesMor2 = morador601.msgs.length, antesProp2 = prop601.msgs.length;
    portaria.enviar({ type: 'call:start', alvo: { tipo: 'apto', apto: '601' }, timeout: 8 });
    await sleep(1500);
    const ended = portaria.msgs.slice(antesPort2).find(m => m.type === 'call:ended');
    check(ended && ended.motivo === 'nao_perturbe', 'E) apto inteiro em DND: call:ended motivo=nao_perturbe');
    check(ended && /Não perturbe/i.test(ended.texto || ''), 'E) texto ao chamador menciona Não perturbe');
    check(!morador601.msgs.slice(antesMor2).find(m => m.type === 'call:incoming') && !prop601.msgs.slice(antesProp2).find(m => m.type === 'call:incoming'), 'E) ninguém do apto é tocado');

    const hist = await http('/api/historico?apto=601');
    const vazouH = contemProibido(hist.json);
    check(vazouH.length === 0, 'histórico do apto 601 não vaza telefone de morador (vazou=' + JSON.stringify(vazouH) + ')');

    await http('/api/nao-perturbe', { method: 'POST', userId: r1.json.usuario.id, body: { ativo: false, userId: r1.json.usuario.id } });
    await http('/api/nao-perturbe', { method: 'POST', userId: rProp.json.usuario.id, body: { ativo: false, userId: rProp.json.usuario.id } });

    // ---- acesso da portaria sem senha e linha ocupada ----
    console.log('\nAcesso da portaria sem senha');
    const portSem = new Cliente({ kind: 'portaria', nome: 'Teste Portaria Sem Senha' }, 'portaria-sem-senha');
    clientes.push(portSem);
    await portSem.conectar();
    check(true, 'F) hello:ok da portaria SEM senha');
    const histPainel = await http('/api/historico', { headers: { 'X-Portaria': '1' } });
    check(histPainel.status === 200 && Array.isArray(histPainel.json), 'F) GET /api/historico com X-Portaria: 1 (sem senha)');
    const telPortAntes = (await http('/api/contatos')).json;
    const telAtual = telPortAntes.portariaTelefone || telPortAntes.portariaTelefoneDigitos || '';
    console.log('  telefone da portaria atualmente salvo:', telAtual || '(vazio)');
    const telSem = await http('/api/portaria/telefone', { method: 'POST', headers: { 'X-Portaria': '1' }, body: { telefone: '21999999999' } });
    check(telSem.status === 401, 'F) POST /api/portaria/telefone sem senha é recusado (401)');
    const telDepois = (await http('/api/contatos')).json;
    const telDepoisFmt = telDepois.portariaTelefone || telDepois.portariaTelefoneDigitos || '';
    check(telDepoisFmt === telAtual, 'F) telefone da portaria NÃO foi alterado no teste');

    console.log('\nH) Origem da conexão (app / serviço em segundo plano)');
    const servico601 = new Cliente({ kind: 'morador', userId: r1.json.usuario.id, origem: 'servico' }, 'servico-601');
    const antigo601 = new Cliente({ kind: 'morador', userId: r1.json.usuario.id }, 'antigo-601');
    clientes.push(servico601, antigo601);
    const hServ = await servico601.conectar();
    const hAnt = await antigo601.conectar();
    check(hServ.origem === 'servico', 'H) hello com origem=servico é reconhecido (hello:ok.origem=' + hServ.origem + ')');
    check(hAnt.origem === 'antigo', 'H) app antigo sem origem continua entrando (origem=' + hAnt.origem + ')');
    servico601.fechar(); antigo601.fechar();
    await sleep(300);

    console.log('\nG) Linha ocupada (por pessoa, não por socket)');
    morador116.autoAtender = true;
    morador116.limparMsgs();
    portaria.limparMsgs();
    portaria.enviar({ type: 'call:start', alvo: { tipo: 'apto', apto: '116' }, timeout: 20 });
    const startedBusy = await portaria.esperar('call:started');
    await portaria.esperar('call:answered');
    check(!!startedBusy.callId, 'G) 116 atendeu a portaria e permanece em chamada');
    const fundo116 = new Cliente({ kind: 'morador', userId: r2.json.usuario.id }, 'morador-116-fundo');
    clientes.push(fundo116);
    await fundo116.conectar();
    check(true, 'G) segundo socket do 116 (simula serviço em fundo) conectou');
    const antesFundo = fundo116.msgs.length;
    morador601.limparMsgs();
    morador601.enviar({ type: 'call:start', alvo: { tipo: 'apto', apto: '116' }, timeout: 8 });
    const endedBusy = await morador601.esperar('call:ended');
    check(endedBusy && endedBusy.motivo === 'ocupado', 'G) segundo chamador recebe call:ended motivo=ocupado');
    check(endedBusy && /ocupada/i.test(endedBusy.texto || ''), 'G) texto ao chamador é "Linha ocupada"');
    check(!fundo116.msgs.slice(antesFundo).find(m => m.type === 'call:incoming'), 'G) socket extra do ocupado NÃO recebe a chamada');
    portaria.enviar({ type: 'call:hangup', callId: startedBusy.callId });
    await sleep(400);
    morador116.autoAtender = false;

    turnResult = await testeTurnPuppeteer(portaria.iceServers.length ? portaria.iceServers : cfg.iceServers);
  } catch (e) {
    falhas++;
    console.log('  ✘ ERRO:', e.stack || e.message);
  }

  for (const c of clientes) c.fechar();
  try {
    const lim = await http('/api/portaria/limpeza', {
      method: 'POST',
      senha: SENHA,
      body: { nomes: nomesLimpeza, telefones: telsLimpeza, usuarioIds: idsLimpeza },
    });
    check(lim.status === 200 && lim.json.ok, `limpeza dos cadastros de teste (removidos=${lim.json.usuariosRemovidos}, status=${lim.status})`);
  } catch (e) {
    check(false, 'limpeza dos cadastros de teste: ' + e.message);
  }

  console.log(`\nResultado: ${ok} verificações OK, ${falhas} falhas`);
  if (turnResult) {
    console.log('TURN:', JSON.stringify({ gather: turnResult.gather, media: turnResult.media, detalhe: turnResult.detalhe, tipos: turnResult.candidatos && turnResult.candidatos.tipos }));
  }
  process.exit(falhas ? 1 : 0);
})();
