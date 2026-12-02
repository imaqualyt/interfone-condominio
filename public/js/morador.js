(function () {
  const $ = s => document.querySelector(s);
  const ROTULO = { morador: 'Morador', proprietario: 'Proprietário' };
  let usuario = null, companheiro = null, app = null, contatos = null, abaAtual = 'contatos';
  const params = new URLSearchParams(location.search);

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const U = window.Unidades;
  const temBlocos = c => !!(c && Array.isArray(c.blocos) && c.blocos.some(Boolean));
  const destinoAviso = a => (!a.bloco || a.bloco === 'todos') ? 'todo o condomínio' : 'bloco ' + a.bloco;
  const rotuloApto = a => U.rotuloUnidade(a.apto) + (a.bloco ? ` · Bloco ${a.bloco}` : '');
  let listaUnidades = [];

  function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, 3500); }
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => { const j = await r.json(); if (!r.ok) throw new Error(j.erro || 'Erro'); return j; });
  function headersMorador(extra) {
    return Object.assign({ 'X-User-Id': (usuario && usuario.id) || '' }, extra || {});
  }
  function salvarUsuario() {
    if (!usuario) return;
    sessionStorage.setItem('interfone.usuario', JSON.stringify(usuario));
    localStorage.setItem('interfone.ultimo', JSON.stringify(usuario));
  }
  function desenharNaoPerturbe() {
    const on = !!(usuario && usuario.naoPerturbe);
    const card = $('#card-nao-perturbe');
    const faixa = $('#faixa-nao-perturbe');
    if (faixa) faixa.hidden = !on;
    if (card) {
      card.classList.toggle('ativo', on);
      const estado = $('#np-estado');
      if (estado) estado.textContent = on ? 'ativado' : 'desligado';
      const dica = $('#np-dica');
      if (dica) dica.textContent = on
        ? 'Não perturbe ativado — ligações não entram. Mensagens continuam chegando.'
        : 'Quando ligado, você não recebe ligações. Mensagens continuam chegando.';
    }
    desenharMeuTelefone();
  }
  function fmtTel(n) {
    return (window.formatarTelefoneBR ? formatarTelefoneBR(n) : n) || '';
  }
  function desenharMeuTelefone() {
    const box = $('#box-meu-tel');
    const tel = $('#meu-telefone');
    if (!box || !tel) return;
    const n = usuario && usuario.telefone;
    const visivel = n && !String(n).includes('•');
    box.hidden = !visivel;
    if (visivel) tel.textContent = 'Seu telefone: ' + fmtTel(n) + ' (só você e o outro contato desta unidade veem).';
    desenharTelefoneCompanheiro();
  }
  function desenharTelefoneCompanheiro() {
    const box = $('#box-comp-tel');
    const p = $('#comp-telefone');
    if (!box || !p || !usuario) { if (box) box.hidden = true; return; }
    box.hidden = false;
    const rot = rotuloCompanheiro();
    const form = $('#form-comp-tel');
    const btn = $('#btn-editar-tel-comp');
    if (companheiro) {
      const n = companheiro.telefone && !String(companheiro.telefone).includes('•') ? fmtTel(companheiro.telefone) : '';
      p.textContent = 'Telefone do ' + rot.toLowerCase() + (companheiro.nome ? ' (' + companheiro.nome + ')' : '') + ': ' + (n || 'não informado') + ' — 2º contato desta unidade, você pode alterar.';
      if (btn) { btn.hidden = !!(form && !form.hidden); btn.textContent = 'Editar telefone do ' + rot.toLowerCase(); }
    } else {
      p.textContent = 'Nenhum ' + rot.toLowerCase() + ' cadastrado nesta unidade. Você pode cadastrar o nome e o telefone (2º número, se o morador não atender).';
      if (btn) { btn.hidden = !!(form && !form.hidden); btn.textContent = 'Cadastrar ' + rot.toLowerCase(); }
    }
  }
  async function atualizarMe() {
    if (!usuario || !usuario.id) return;
    try {
      const r = await fetch('/api/me', { headers: headersMorador() });
      const j = await r.json();
      if (r.ok) aplicarPainel(j);
    } catch (e) {}
  }
  function aplicarPainel(j) {
    if (j && j.usuario) usuario = Object.assign({}, usuario || {}, j.usuario);
    companheiro = (j && j.companheiro) || null;
    salvarUsuario();
    desenharNaoPerturbe();
  }
  function papelCompanheiro() {
    return (usuario && usuario.papel === 'proprietario') ? 'morador' : 'proprietario';
  }
  function rotuloCompanheiro() {
    return ROTULO[papelCompanheiro()] || 'Proprietário';
  }
  async function alternarNaoPerturbe() {
    if (!usuario) return;
    const anterior = !!usuario.naoPerturbe;
    const proximo = !anterior;
    usuario.naoPerturbe = proximo;
    salvarUsuario();
    desenharNaoPerturbe();
    toast(proximo ? 'Não perturbe ativado' : 'Não perturbe desativado');
    try {
      const r = await fetch('/api/nao-perturbe', {
        method: 'POST',
        headers: headersMorador({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ ativo: proximo, userId: usuario.id })
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.erro || 'Erro');
      if (j.usuario) usuario = Object.assign({}, usuario, j.usuario);
      salvarUsuario();
      desenharNaoPerturbe();
    } catch (err) {
      usuario.naoPerturbe = anterior;
      salvarUsuario();
      desenharNaoPerturbe();
      toast('Não foi possível alterar Não perturbe. ' + err.message);
    }
  }

  // ---------- autenticação
  function preencherSelects() {
    const filtra = q => listaUnidades.filter(a => U.corresponde(a.apto, q));
    const html = lista => U.opcoesAgrupadas(lista, esc);
    const prevC = $('#c-apto').value, prevE = $('#e-apto').value;
    $('#c-apto').innerHTML = html(filtra($('#c-apto-busca') ? $('#c-apto-busca').value : ''));
    $('#e-apto').innerHTML = html(filtra($('#e-apto-busca') ? $('#e-apto-busca').value : ''));
    if ([...$('#c-apto').options].some(o => o.value === prevC)) $('#c-apto').value = prevC;
    if ([...$('#e-apto').options].some(o => o.value === prevE)) $('#e-apto').value = prevE;
  }
  async function carregarAptos() {
    try {
      listaUnidades = await (await fetch('/api/apartamentos')).json();
      localStorage.setItem('interfone.aptos.json', JSON.stringify(listaUnidades));
      preencherSelects();
    } catch {
      try { listaUnidades = JSON.parse(localStorage.getItem('interfone.aptos.json') || '[]'); } catch { listaUnidades = []; }
      if (listaUnidades.length) preencherSelects();
    }
  }
  if ($('#c-apto-busca')) $('#c-apto-busca').oninput = preencherSelects;
  if ($('#e-apto-busca')) $('#e-apto-busca').oninput = preencherSelects;
  $('#aba-cad').onclick = () => { $('#form-cad').hidden = false; $('#form-ent').hidden = true; $('#aba-cad').classList.add('ativa'); $('#aba-ent').classList.remove('ativa'); };
  $('#aba-ent').onclick = () => { $('#form-cad').hidden = true; $('#form-ent').hidden = false; $('#aba-ent').classList.add('ativa'); $('#aba-cad').classList.remove('ativa'); };
  $('#form-cad').onsubmit = async e => {
    e.preventDefault(); $('#erro-cad').textContent = '';
    try { const r = await post('/api/registrar', { nome: $('#c-nome').value, apto: $('#c-apto').value, telefone: $('#c-tel').value, papel: $('#c-papel').value }); entrar(r.usuario); }
    catch (err) { $('#erro-cad').textContent = err.message; }
  };
  $('#form-ent').onsubmit = async e => {
    e.preventDefault(); $('#erro-ent').textContent = '';
    try { const r = await post('/api/entrar', { apto: $('#e-apto').value, telefone: $('#e-tel').value }); entrar(r.usuario); }
    catch (err) { $('#erro-ent').textContent = err.message; }
  };
  function entrar(u) {
    usuario = u;
    sessionStorage.setItem('interfone.usuario', JSON.stringify(u)); // por aba: permite testar vários moradores em abas diferentes
    localStorage.setItem('interfone.ultimo', JSON.stringify(u));
    $('#tela-auth').hidden = true; $('#tela-app').hidden = false;
    $('#titulo').firstChild.textContent = u.nome;
    $('#subtitulo').textContent = U.rotuloUnidade(u.apto) + (u.bloco ? ` · Bloco ${u.bloco}` : '') + ` · ${ROTULO[u.papel]}`;
    desenharNaoPerturbe();
    atualizarMe();
    if (u.bloco) {
      $('#nome-bloco').textContent = 'Bloco ' + u.bloco;
      $('#aviso-enviar').textContent = 'Enviar para todos do bloco';
      const dica = $('#aviso-dica'); if (dica) dica.textContent = 'Grupo simples por bloco: texto avisado a todos os moradores online do bloco e à portaria.';
    } else {
      $('#nome-bloco').textContent = 'condomínio';
      $('#aviso-enviar').textContent = 'Enviar para todos';
      const dica = $('#aviso-dica'); if (dica) dica.textContent = 'O texto chega a todos os moradores online e à portaria.';
    }
    document.title = `Interfone — ${u.nome} (${u.apto}/${u.papel === 'morador' ? 'M' : 'P'})`;
    iniciarApp();
  }
  function sair() { sessionStorage.removeItem('interfone.usuario'); localStorage.removeItem('interfone.ultimo'); if (app) app.parar(); location.href = '/morador/'; }
  $('#btn-sair').onclick = sair;

  // ---------- app
  function iniciarApp() {
    app = new Interfone({
      kind: 'morador',
      hello: () => ({ kind: 'morador', userId: usuario.id }),
      onEvent: (tipo, d) => {
        if (tipo === 'conexao') {
          const p = $('#pill-conexao'); p.hidden = false; p.textContent = d ? 'online' : 'offline'; p.className = 'pill ' + (d ? 'on' : 'off');
          if (d) {
            carregarContatos(); carregarAvisos(); carregarHistorico();
            if (window.InterfoneChat) InterfoneChat.iniciar({ papel: 'morador', apto: usuario.apto, userId: usuario.id });
          }
        }
        else if (tipo === 'toast') toast(d.texto);
        else if (tipo === 'nao-perturbe') {
          if (d.usuario) usuario = Object.assign({}, usuario, d.usuario);
          else usuario.naoPerturbe = !!d.ativo;
          salvarUsuario();
          desenharNaoPerturbe();
        }
        else if (tipo === 'contatos:update' || tipo === 'portaria:telefone') carregarContatos();
        else if (tipo === 'aviso') { carregarAvisos(); if (d.aviso.de.nome !== usuario.nome) { toast('📢 ' + d.aviso.texto); app.notificarTexto('Aviso — ' + d.aviso.de.nome, d.aviso.texto); } }
        else if (tipo === 'historico:novo') carregarHistorico();
        else if (tipo === 'mensagem:nova' || tipo === 'mensagem:nao-lidas') {
          if (window.InterfoneChat) InterfoneChat.onEvent(tipo, d);
        }
        else if (tipo === 'erro' && d.codigo === 'usuario_invalido') { toast(d.texto); setTimeout(sair, 1500); }
      }
    });
    window.interfone = app; window.__usuario = usuario;
    app.conectar();
    carregarContatos();
  }

  if ($('#busca-morador')) $('#busca-morador').oninput = () => { if (contatos) carregarContatos(); };
  if ($('#card-nao-perturbe')) $('#card-nao-perturbe').onclick = alternarNaoPerturbe;
  async function carregarContatos() {
    try { contatos = await (await fetch('/api/contatos')).json(); localStorage.setItem('interfone.contatos', JSON.stringify(contatos)); }
    catch { const c = localStorage.getItem('interfone.contatos'); if (!c) return; contatos = JSON.parse(c); }
    const online = !!contatos.portariaOnline;
    $('#portaria-status').textContent = online ? '● Atendimento disponível' : '○ Ninguém online no painel agora';
    const tel = contatos.portariaTelefoneDigitos || '';
    const fone = $('#portaria-fone');
    const linha = $('#ligar-linha');
    const cardPortaria = $('#card-portaria');
    if (tel) {
      fone.hidden = false;
      fone.textContent = 'Tel.: ' + (contatos.portariaTelefone || (window.formatarTelefoneBR ? formatarTelefoneBR(tel) : tel));
      linha.hidden = false;
      linha.href = window.hrefTelBR ? hrefTelBR(tel) : ('tel:+55' + tel);
    } else {
      fone.hidden = true;
      linha.hidden = true;
      linha.removeAttribute('href');
    }
    if (cardPortaria) cardPortaria.classList.toggle('destaque-linha', !online && !!tel);
    const q = ($('#busca-morador') ? $('#busca-morador').value : '').trim();
    const card = a => {
      const outros = a.moradores.filter(m => m.id !== usuario.id);
      const proprio = a.apto === usuario.apto;
      return `<div class="apto" data-apto="${esc(a.apto)}"><div class="apto-topo"><div><span class="apto-nome">${esc(U.rotuloUnidade(a.apto))}</span>${proprio ? ' <span class="apto-bloco">(seu)</span>' : ''}</div>
          <button class="ligar-apto precisa-rede" data-apto="${esc(a.apto)}" ${outros.length ? '' : 'disabled'} type="button">📞 Ligar</button></div>
          ${a.moradores.length ? a.moradores.map(m => `<div class="pessoa"><span class="dot ${m.online ? 'on' : ''}"></span><div class="info">${U.nomeCorresponde(m.nome, q) ? '<mark class="achado">' + esc(m.nome) + '</mark>' : esc(m.nome)}<small>${ROTULO[m.papel] || ''} · ${m.online ? 'online' : 'offline'}${m.naoPerturbe ? ' <span class="np-aviso">🌙 Não perturbe — não está atendendo</span>' : ''}</small></div></div>`).join('') : '<div class="pessoa"><div class="info"><small>Ninguém cadastrado ainda</small></div></div>'}
        </div>`;
    };
    const grupos = new Map();
    for (const a of contatos.apartamentos.filter(a => U.correspondeApto(a, q))) {
      const usarBloco = temBlocos(contatos);
      const key = usarBloco ? (a.bloco || '') : U.chaveGrupo(a.apto);
      const titulo = usarBloco ? (a.bloco ? 'Bloco ' + a.bloco : '') : U.rotuloGrupo(key);
      if (!grupos.has(key)) grupos.set(key, { titulo, aptos: [] });
      grupos.get(key).aptos.push(a);
    }
    if (!grupos.size) { $('#lista-contatos').innerHTML = '<div class="vazio">Nenhum apartamento ou morador encontrado.</div>'; return; }
    $('#lista-contatos').innerHTML = [...grupos.values()].map(g =>
      (g.titulo ? `<h3 class="grupo-aptos">${esc(g.titulo)}</h3>` : '') + '<div class="grade-aptos">' + g.aptos.map(card).join('') + '</div>'
    ).join('');
  }
  $('#lista-contatos').onclick = e => {
    const b = e.target.closest('.ligar-apto'); if (!b) return;
    app.ligar({ tipo: 'apto', apto: b.dataset.apto }, U.rotuloUnidade(b.dataset.apto));
  };
  $('#ligar-portaria').onclick = () => app.ligar({ tipo: 'portaria' }, 'Portaria');
  $('#btn-notif').onclick = async () => {
    const p = await Interfone.pedirPermissaoNotificacao();
    toast(p === 'granted' ? 'Notificações ativadas.' : p === 'denied' ? 'Notificações bloqueadas no navegador.' : 'Notificações indisponíveis neste navegador.');
  };

  async function carregarAvisos() {
    try {
      const qs = usuario.bloco ? ('?bloco=' + encodeURIComponent(usuario.bloco)) : '';
      const l = await (await fetch('/api/avisos' + qs)).json();
      $('#lista-avisos').innerHTML = l.length ? l.map(a => `<div class="aviso"><strong>${esc(a.texto)}</strong><small>${esc(a.de.nome)}${a.de.apto ? ' · apto ' + esc(a.de.apto) : ''} · ${esc(destinoAviso(a))} · ${U.formatarDataHoraSP(a.em)}</small></div>`).join('') : '<div class="vazio">Nenhum aviso ainda.</div>';
    } catch {}
  }
  $('#aviso-enviar').onclick = () => { const t = $('#aviso-texto').value.trim(); if (!t) return; app.enviar({ type: 'aviso', texto: t }); $('#aviso-texto').value = ''; toast(usuario.bloco ? 'Aviso enviado ao bloco.' : 'Aviso enviado ao condomínio.'); };

  const RES = { atendida: 'Atendida', indisponivel: 'Indisponível', ocupado: 'Ocupado', cancelada: 'Não atendida', nao_perturbe: 'Não perturbe' };
  async function carregarHistorico() {
    try {
      const l = await (await fetch('/api/historico?apto=' + usuario.apto)).json();
      $('#lista-historico').innerHTML = l.length ? l.map(h => `<div class="hist-item"><span class="tag ${h.resultado}">${RES[h.resultado]}</span>${h.fallback ? '<span class="tag fallback">2º número</span>' : ''}
        <strong>${esc(h.de.nome)}${h.de.apto ? ' (' + esc(U.rotuloUnidade(h.de.apto)) + ')' : ''} → ${h.para.tipo === 'portaria' ? 'Portaria' : esc(U.rotuloUnidade(h.para.apto))}</strong>
        <div class="tent">${U.formatarDataHoraSP(h.em)}${h.atendidaPor ? ' · atendeu: ' + esc(h.atendidaPor.nome) + ' · ' + h.duracaoSeg + 's' : ''}</div></div>`).join('') : '<div class="vazio">Sem ligações ainda.</div>';
    } catch {}
  }

  document.querySelectorAll('.abas [data-aba]').forEach(b => b.onclick = () => {
    abaAtual = b.dataset.aba;
    document.querySelectorAll('.abas [data-aba]').forEach(x => x.classList.toggle('ativa', x === b));
    ['contatos', 'mensagens', 'avisos', 'historico'].forEach(n => { const el = $('#aba-' + n); if (el) el.hidden = n !== abaAtual; });
  });

  // 1.0.16: o próprio morador edita o telefone do cadastro (ninguém mais vê este número).
  const btnEditarTel = $('#btn-editar-tel');
  const formMeuTel = $('#form-meu-tel');
  if (btnEditarTel && formMeuTel) {
    btnEditarTel.onclick = () => {
      formMeuTel.hidden = false;
      btnEditarTel.hidden = true;
      const erro = $('#erro-meu-tel'); if (erro) erro.textContent = '';
      const input = $('#novo-tel');
      if (input) {
        input.value = fmtTel(usuario && usuario.telefone);
        input.focus();
        input.select();
      }
    };
  }
  if ($('#btn-cancelar-tel')) $('#btn-cancelar-tel').onclick = () => {
    if (formMeuTel) formMeuTel.hidden = true;
    if (btnEditarTel) btnEditarTel.hidden = false;
    const erro = $('#erro-meu-tel'); if (erro) erro.textContent = '';
  };
  if ($('#btn-salvar-tel')) $('#btn-salvar-tel').onclick = async () => {
    if (!usuario) return;
    const input = $('#novo-tel');
    const erro = $('#erro-meu-tel');
    const d = String((input && input.value) || '').replace(/\D/g, '');
    if (erro) erro.textContent = '';
    if (d.length < 10 || d.length > 13) { if (erro) erro.textContent = 'Telefone inválido (use DDD + número).'; return; }
    const btn = $('#btn-salvar-tel');
    if (btn) btn.disabled = true;
    try {
      const r = await fetch('/api/me/telefone', {
        method: 'POST',
        headers: headersMorador({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ telefone: d, userId: usuario.id })
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.erro || 'Não foi possível salvar.');
      if (j.usuario) usuario = Object.assign({}, usuario, j.usuario);
      salvarUsuario();
      desenharMeuTelefone();
      if (formMeuTel) formMeuTel.hidden = true;
      if (btnEditarTel) btnEditarTel.hidden = false;
      toast('Telefone atualizado.');
    } catch (err) {
      if (erro) erro.textContent = err.message;
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  // 1.0.17: editar/cadastrar o telefone do outro contato da mesma unidade (morador ↔ proprietário).
  const btnEditarComp = $('#btn-editar-tel-comp');
  const formCompTel = $('#form-comp-tel');
  function abrirFormComp() {
    if (!formCompTel) return;
    formCompTel.hidden = false;
    if (btnEditarComp) btnEditarComp.hidden = true;
    const erro = $('#erro-comp-tel'); if (erro) erro.textContent = '';
    const nome = $('#nome-comp');
    const tel = $('#tel-comp');
    const label = $('#label-nome-comp');
    const precisaNome = !companheiro;
    if (nome) {
      nome.value = (companheiro && companheiro.nome) || '';
      nome.hidden = false;
      nome.parentNode && nome.parentNode;
    }
    if (label) { label.hidden = false; label.textContent = 'Nome do ' + rotuloCompanheiro().toLowerCase(); }
    if (tel) {
      tel.value = fmtTel(companheiro && companheiro.telefone);
      (precisaNome && nome ? nome : tel).focus();
    }
  }
  if (btnEditarComp) btnEditarComp.onclick = abrirFormComp;
  if ($('#btn-cancelar-tel-comp')) $('#btn-cancelar-tel-comp').onclick = () => {
    if (formCompTel) formCompTel.hidden = true;
    if (btnEditarComp) btnEditarComp.hidden = false;
    const erro = $('#erro-comp-tel'); if (erro) erro.textContent = '';
    desenharTelefoneCompanheiro();
  };
  if ($('#btn-salvar-tel-comp')) $('#btn-salvar-tel-comp').onclick = async () => {
    if (!usuario) return;
    const erro = $('#erro-comp-tel');
    const d = String(($('#tel-comp') && $('#tel-comp').value) || '').replace(/\D/g, '');
    const nome = String(($('#nome-comp') && $('#nome-comp').value) || '').trim();
    if (erro) erro.textContent = '';
    if (d.length < 10 || d.length > 13) { if (erro) erro.textContent = 'Telefone inválido (use DDD + número).'; return; }
    if (!companheiro && nome.length < 2) { if (erro) erro.textContent = 'Informe o nome do ' + rotuloCompanheiro().toLowerCase() + '.'; return; }
    const btn = $('#btn-salvar-tel-comp');
    if (btn) btn.disabled = true;
    try {
      const r = await fetch('/api/unidade/telefone', {
        method: 'POST',
        headers: headersMorador({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ papel: papelCompanheiro(), telefone: d, nome: nome, userId: usuario.id })
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.erro || 'Não foi possível salvar.');
      aplicarPainel(j);
      if (formCompTel) formCompTel.hidden = true;
      if (btnEditarComp) btnEditarComp.hidden = false;
      toast(j.criado ? (rotuloCompanheiro() + ' cadastrado.') : ('Telefone do ' + rotuloCompanheiro().toLowerCase() + ' atualizado.'));
    } catch (err) {
      if (erro) erro.textContent = err.message;
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  // ---------- início
  carregarAptos().then(() => {
    const salvo = sessionStorage.getItem('interfone.usuario');
    const ultimo = localStorage.getItem('interfone.ultimo');
    if (salvo) return entrar(JSON.parse(salvo));
    if (ultimo && params.get('origem') === 'pwa') return entrar(JSON.parse(ultimo)); // app instalado reabre já logado
    if (ultimo) { // aba nova: facilita "Entrar" com o último cadastro
      const u = JSON.parse(ultimo); $('#e-apto').value = u.apto;
      $('#aba-ent').click();
    }
  });
})();
