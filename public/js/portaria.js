(function () {
  const $ = s => document.querySelector(s);
  const ROTULO = { morador: 'Morador', proprietario: 'Proprietário' };
  const params = new URLSearchParams(location.search);
  let app = null, contatos = null, nome = 'Portaria', senhaAlteracao = '';

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const temBlocos = c => !!(c && Array.isArray(c.blocos) && c.blocos.some(Boolean));
  const U = window.Unidades;
  const destinoAviso = a => (!a.bloco || a.bloco === 'todos') ? 'todo o condomínio' : 'bloco ' + a.bloco;

  function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, 3500); }

  function headersPortaria(extra) {
    const h = Object.assign({ 'X-Portaria': '1' }, extra || {});
    if (senhaAlteracao) h['X-Portaria-Senha'] = senhaAlteracao;
    return h;
  }
  function abrirPainel() {
    sessionStorage.setItem('interfone.porteiro', JSON.stringify({ nome }));
    $('#tela-entrada').hidden = true; $('#tela-painel').hidden = false;
    $('#subtitulo').textContent = 'Logado como ' + nome;
    document.title = 'Interfone Higino — Portaria (' + nome + ')';
    carregarContatos();
    carregarHistorico();
    carregarAvisos();
  }
  function mostrarErroEntrada(texto) {
    const el = $('#p-erro'); if (el) el.textContent = texto || '';
    const btn = $('#p-entrar'); if (btn) { btn.disabled = false; btn.textContent = 'Abrir painel e receber chamadas'; }
  }
  function entrar() {
    nome = ($('#p-nome').value || 'Portaria').trim() || 'Portaria';
    mostrarErroEntrada('');
    const btn = $('#p-entrar'); if (btn) { btn.disabled = true; btn.textContent = 'Entrando…'; }
    if (app) { app.parar(); app = null; }
    app = new Interfone({
      kind: 'portaria',
      hello: () => ({ kind: 'portaria', nome }),
      onEvent: (tipo, d) => {
        if (tipo === 'conexao') {
          const p = $('#pill-conexao'); p.hidden = false; p.textContent = d ? 'online' : 'offline'; p.className = 'pill ' + (d ? 'on' : 'off');
          if (d) {
            abrirPainel();
            if (window.InterfoneChat) InterfoneChat.iniciar({ papel: 'portaria' });
          }
        }
        else if (tipo === 'erro' && d.codigo === 'senha_invalida') { mostrarErroEntrada('Senha incorreta'); }
        else if (tipo === 'toast') toast(d.texto);
        else if (tipo === 'contatos:update') carregarContatos();
        else if (tipo === 'historico:novo') carregarHistorico();
        else if (tipo === 'aviso') { carregarAvisos(); }
        else if (tipo === 'portaria:telefone') preencherTelPortaria(d, false);
        else if (tipo === 'mensagem:nova' || tipo === 'mensagem:nao-lidas') {
          if (window.InterfoneChat) InterfoneChat.onEvent(tipo, d);
        }
      }
    });
    window.interfone = app;
    app.conectar();
  }
  $('#p-entrar').onclick = entrar;
  $('#p-nome').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); entrar(); } });

  async function carregarContatos() {
    try { contatos = await (await fetch('/api/contatos')).json(); localStorage.setItem('interfone.contatos', JSON.stringify(contatos)); }
    catch { const c = localStorage.getItem('interfone.contatos'); if (!c) return; contatos = JSON.parse(c); }
    const sel = $('#aviso-bloco');
    const titulo = $('#aviso-titulo');
    if (temBlocos(contatos)) {
      sel.hidden = false;
      sel.innerHTML = '<option value="todos">Todos os blocos</option>' + contatos.blocos.map(b => `<option value="${esc(b)}">Bloco ${esc(b)}</option>`).join('');
      if (titulo) titulo.textContent = 'Aviso para um bloco';
    } else {
      sel.hidden = true;
      sel.innerHTML = '<option value="todos" selected>Todo o condomínio</option>';
      if (titulo) titulo.textContent = 'Aviso ao condomínio';
    }
    desenharAptos();
    preencherTelPortaria(contatos, false);
  }
  // Nome que bateu com a busca aparece marcado (busca por nome, 1.0.15).
  function nomeComDestaque(nome) {
    const q = $('#busca') ? $('#busca').value : '';
    return U.nomeCorresponde(nome, q) ? '<mark class="achado">' + esc(nome) + '</mark>' : esc(nome);
  }
  function cardApto(a) {
    return `<div class="apto" data-apto="${esc(a.apto)}"><div class="apto-topo"><div><span class="apto-nome">${esc(U.rotuloUnidade(a.apto))}</span>${a.bloco ? ' <span class="apto-bloco">Bloco ' + esc(a.bloco) + '</span>' : ''}</div>
        <button class="ligar-apto precisa-rede" data-apto="${esc(a.apto)}" ${a.moradores.length ? '' : 'disabled'} type="button">📞 Chamar</button></div>
        ${a.moradores.length ? a.moradores.map((m, i) => `<div class="pessoa"><span class="dot ${m.online ? 'on' : ''}"></span><div class="info">${i + 1}º · ${nomeComDestaque(m.nome)}<small>${ROTULO[m.papel] || ''} · ${m.online ? 'online' : 'offline'}${m.naoPerturbe ? ' <span class="np-aviso">🌙 Não perturbe — não está atendendo</span>' : ''}</small></div></div>`).join('') : '<div class="pessoa"><div class="info"><small>Ninguém cadastrado</small></div></div>'}
      </div>`;
  }
  function desenharAptos() {
    if (!contatos) return;
    const q = $('#busca').value.trim();
    const lista = contatos.apartamentos.filter(a => U.correspondeApto(a, q));
    if (!lista.length) { $('#lista-aptos').innerHTML = '<div class="vazio">Nenhum apartamento ou morador encontrado.</div>'; return; }
    const grupos = new Map();
    for (const a of lista) {
      const usarBloco = temBlocos(contatos);
      const key = usarBloco ? (a.bloco || '') : U.chaveGrupo(a.apto);
      const titulo = usarBloco ? (a.bloco ? 'Bloco ' + a.bloco : '') : U.rotuloGrupo(key);
      if (!grupos.has(key)) grupos.set(key, { titulo, aptos: [] });
      grupos.get(key).aptos.push(a);
    }
    $('#lista-aptos').innerHTML = [...grupos.values()].map(g =>
      (g.titulo ? `<h3 class="grupo-aptos">${esc(g.titulo)}</h3>` : '') + '<div class="grade-aptos">' + g.aptos.map(cardApto).join('') + '</div>'
    ).join('');
  }
  $('#busca').oninput = desenharAptos;
  $('#lista-aptos').onclick = e => { const b = e.target.closest('.ligar-apto'); if (b) app.ligar({ tipo: 'apto', apto: b.dataset.apto }, U.rotuloUnidade(b.dataset.apto)); };

  const RES = { atendida: 'Atendida', indisponivel: 'Indisponível', ocupado: 'Ocupado', cancelada: 'Não atendida', nao_perturbe: 'Não perturbe' };
  const TENT = { atendida: 'atendeu', recusada: 'recusou', sem_resposta: 'não atendeu', offline: 'fora do ar', ocupado: 'ocupado', cancelada: 'cancelada' };
  async function carregarHistorico() {
    try {
      const l = await (await fetch('/api/historico', { headers: headersPortaria() })).json();
      $('#lista-historico').innerHTML = l.length ? l.map(h => `<div class="hist-item" data-resultado="${h.resultado}"><span class="tag ${h.resultado}">${RES[h.resultado]}</span>${h.fallback ? '<span class="tag fallback">usou 2º número</span>' : ''}
        <strong>${h.de.tipo === 'portaria' ? 'Portaria' : esc(h.de.nome) + ' (' + esc(U.rotuloUnidade(h.de.apto)) + ')'} → ${h.para.tipo === 'portaria' ? 'Portaria' : esc(U.rotuloUnidade(h.para.apto))}</strong>
        <div class="tent">${U.formatarDataHoraSP(h.em)}${h.atendidaPor ? ' · atendeu: ' + esc(h.atendidaPor.nome) + ' · ' + h.duracaoSeg + 's' : ''}</div>
        <div class="tent">${h.tentativas.map((t, i) => `${i + 1}º ${esc(t.nome)}: ${TENT[t.resultado] || '—'}`).join(' → ') || 'sem destinatários'}</div></div>`).join('') : '<div class="vazio">Sem chamadas ainda.</div>';
    } catch {}
  }

  async function carregarAvisos() {
    try {
      const l = await (await fetch('/api/avisos')).json();
      $('#lista-avisos').innerHTML = l.length ? l.map(a => `<div class="aviso"><strong>${esc(a.texto)}</strong><small>${esc(a.de.nome)}${a.de.apto ? ' · apto ' + esc(a.de.apto) : ''} · ${esc(destinoAviso(a))} · ${U.formatarDataHoraSP(a.em)}</small></div>`).join('') : '<div class="vazio">Nenhum aviso ainda.</div>';
    } catch {}
  }
  $('#aviso-enviar').onclick = () => { const t = $('#aviso-texto').value.trim(); if (!t) return; app.enviar({ type: 'aviso', bloco: $('#aviso-bloco').value, texto: t }); $('#aviso-texto').value = ''; toast('Aviso enviado.'); };
  $('#btn-notif').onclick = async () => {
    const p = await Interfone.pedirPermissaoNotificacao();
    toast(p === 'granted' ? 'Notificações ativadas.' : p === 'denied' ? 'Notificações bloqueadas no navegador.' : 'Notificações indisponíveis.');
  };
  document.querySelectorAll('.abas [data-aba]').forEach(b => b.onclick = () => {
    document.querySelectorAll('.abas [data-aba]').forEach(x => x.classList.toggle('ativa', x === b));
    ['chamar', 'mensagens', 'historico', 'avisos'].forEach(n => { const el = $('#aba-' + n); if (el) el.hidden = n !== b.dataset.aba; });
    if (b.dataset.aba === 'mensagens' && window.InterfoneChat) InterfoneChat.carregarConversas();
  });

  let telPortariaSujo = false;
  function textoTelAtual(fmt) {
    return fmt ? ('Número atual: ' + fmt) : 'Nenhum número cadastrado ainda.';
  }
  function preencherTelPortaria(d, forcar) {
    if (!d) return;
    const fmt = d.portariaTelefone || (window.formatarTelefoneBR ? formatarTelefoneBR(d.portariaTelefoneDigitos) : '') || '';
    const atual = $('#tel-portaria-atual');
    if (atual) atual.textContent = textoTelAtual(fmt);
    const edAtual = $('#tel-portaria-editor-atual');
    if (edAtual) edAtual.textContent = textoTelAtual(fmt);
    const input = $('#tel-portaria');
    if (input && (forcar || !telPortariaSujo)) input.value = fmt;
  }
  function fecharEditorTel(manterOk) {
    senhaAlteracao = '';
    telPortariaSujo = false;
    const pedir = $('#tel-portaria-pedir-editar'); if (pedir) pedir.hidden = false;
    const box = $('#tel-portaria-senha-box'); if (box) box.hidden = true;
    const ed = $('#tel-portaria-editor'); if (ed) ed.hidden = true;
    const inp = $('#tel-portaria'); if (inp) { inp.hidden = true; inp.disabled = true; }
    const lab = $('#tel-portaria-label'); if (lab) lab.hidden = true;
    const salv = $('#tel-portaria-salvar'); if (salv) salv.hidden = true;
    const lib = $('#tel-portaria-liberar'); if (lib) lib.hidden = false;
    const se = $('#tel-portaria-senha-erro'); if (se) se.textContent = '';
    const er = $('#tel-portaria-erro'); if (er) er.textContent = '';
    if (!manterOk) { const ok = $('#tel-portaria-ok'); if (ok) ok.hidden = true; }
  }
  const inputTel = $('#tel-portaria');
  if (inputTel) inputTel.addEventListener('input', () => { telPortariaSujo = true; $('#tel-portaria-ok').hidden = true; $('#tel-portaria-erro').textContent = ''; });
  const pedirEditar = $('#tel-portaria-pedir-editar');
  if (pedirEditar) pedirEditar.onclick = () => {
    $('#tel-portaria-ok').hidden = true;
    $('#tel-portaria-erro').textContent = '';
    pedirEditar.hidden = true;
    $('#tel-portaria-senha-box').hidden = false;
    $('#tel-portaria-senha').value = '';
    $('#tel-portaria-senha-erro').textContent = '';
    $('#tel-portaria-senha').focus();
  };
  const confSenha = $('#tel-portaria-confirmar-senha');
  if (confSenha) confSenha.onclick = () => {
    const snh = ($('#tel-portaria-senha').value || '').trim();
    if (!snh) { $('#tel-portaria-senha-erro').textContent = 'Informe a senha.'; return; }
    senhaAlteracao = snh;
    $('#tel-portaria-senha-box').hidden = true;
    $('#tel-portaria-editor').hidden = false;
    $('#tel-portaria-editor-atual').textContent = $('#tel-portaria-atual').textContent;
    $('#tel-portaria-liberar').hidden = false;
    $('#tel-portaria').hidden = true;
    $('#tel-portaria').disabled = true;
    $('#tel-portaria-label').hidden = true;
    $('#tel-portaria-salvar').hidden = true;
  };
  if ($('#tel-portaria-senha')) $('#tel-portaria-senha').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); if (confSenha) confSenha.click(); } });
  const liberar = $('#tel-portaria-liberar');
  if (liberar) liberar.onclick = () => {
    liberar.hidden = true;
    $('#tel-portaria-label').hidden = false;
    const inp = $('#tel-portaria');
    inp.hidden = false; inp.disabled = false;
    $('#tel-portaria-salvar').hidden = false;
    inp.focus();
  };
  $('#tel-portaria-salvar').onclick = async () => {
    const erro = $('#tel-portaria-erro'); const ok = $('#tel-portaria-ok');
    erro.textContent = ''; ok.hidden = true;
    if (!senhaAlteracao) { erro.textContent = 'Informe a senha para alterar o número.'; return; }
    const bruto = $('#tel-portaria').value;
    const d = window.soDigitosTel ? soDigitosTel(bruto) : String(bruto || '').replace(/\D/g, '');
    if (d && (d.length < 10 || d.length > 13)) { erro.textContent = 'Telefone inválido (use DDD + número).'; return; }
    try {
      const r = await fetch('/api/portaria/telefone', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Portaria-Senha': senhaAlteracao }, body: JSON.stringify({ telefone: d, senha: senhaAlteracao }) });
      const j = await r.json();
      if (!r.ok) { erro.textContent = j.erro || (r.status === 401 ? 'Senha incorreta' : 'Não foi possível salvar.'); return; }
      telPortariaSujo = false;
      preencherTelPortaria(j, true);
      fecharEditorTel(true);
      ok.hidden = false;
      toast('Telefone da portaria salvo.');
    } catch (e) { erro.textContent = 'Sem conexão com o servidor.'; }
  };

  const salvo = sessionStorage.getItem('interfone.porteiro');
  if (salvo) {
    try {
      const o = JSON.parse(salvo);
      if (o && typeof o === 'object') {
        if (o.nome) $('#p-nome').value = o.nome;
        entrar();
      } else {
        $('#p-nome').value = salvo; // formato antigo: só o nome
        entrar();
      }
    } catch { $('#p-nome').value = salvo; }
  } else if (params.get('nome')) {
    $('#p-nome').value = params.get('nome');
  }
})();
