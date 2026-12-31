// Liga a página oficial do Nightscout ao nosso servidor, no lugar do Socket.IO.
// A página original pergunta ao servidor o tempo todo. Aqui ela recebe tudo de uma vez ao abrir
// e, depois, só o que for novo, pelo mesmo canal ao vivo da página simples, que não grava nada no banco.
(function () {
  'use strict';
  var MIN = 60000, DIA = 86400000, SENHA_NOSSA = 'nuvem-senha', SENHA_DELES = 'apisecrethash';

  // ---------- Uma senha só para as duas páginas ----------
  try {
    var guardada = localStorage.getItem(SENHA_NOSSA);
    if (guardada) localStorage.setItem(SENHA_DELES, guardada);
    var raiz = Object.getPrototypeOf(localStorage), por = raiz.setItem, tirar = raiz.removeItem; // o nome Storage é trocado pelo programa oficial
    raiz.setItem = function (k, v) { por.call(this, k, v); if (this === localStorage && k === SENHA_DELES && /^[0-9a-f]{40}$/.test(v)) por.call(this, SENHA_NOSSA, v); };
    raiz.removeItem = function (k) { tirar.call(this, k); if (this === localStorage && k === SENHA_DELES) tirar.call(this, SENHA_NOSSA); };
  } catch (e) { /* navegador sem memória */ }

  function Canal() { this.ouvintes = {}; }
  Canal.prototype.on = function (nome, f) { (this.ouvintes[nome] = this.ouvintes[nome] || []).push(f); return this; };
  Canal.prototype.contar = function (nome, dado) { (this.ouvintes[nome] || []).slice().forEach(function (f) { f(dado); }); };

  var dados = new Canal(), alarmes = new Canal(), senha = null, ws = null, tentativas = 0, ultima = null, limites = null, status = [], recarga = null;
  var acesso = { read: false, write: false, write_treatment: false }, aberta = false; // aberta: já entrou, com senha, com token ou por leitura liberada

  function pedir(caminho, opcoes) {
    opcoes = opcoes || {};
    return fetch(caminho, { method: opcoes.method || 'GET', cache: 'no-store', headers: { 'api-secret': senha || '', accept: 'application/json', 'content-type': 'application/json' }, body: opcoes.corpo ? JSON.stringify(opcoes.corpo) : undefined })
      .then(function (r) {
        return r.text().then(function (t) {
          var j = null; try { j = JSON.parse(t); } catch (e) { /* página de erro da Cloudflare */ }
          // Cota estourada: a página simples tem o aviso que qualquer pessoa entende.
          if (r.status === 429 || (j && j.error && j.error.code === 'storage_quota_exceeded') || (!j && /1027|error code: 10\d\d/.test(t))) { location.replace('/'); throw new Error('cota'); }
          if (r.status === 401) throw new Error('senha');
          if (!r.ok) throw new Error('servidor');
          return j;
        });
      });
  }
  var comMills = function (d) { d.mills = Date.parse(d.created_at); return d; };
  var glicemia = function (g) { return { _id: 'g' + g[0], mills: g[0], mgdl: g[1], direction: g[2], device: g[3] || '', type: 'sgv' }; };

  // Altura de cada tratamento no gráfico: a glicemia do momento. No oficial, esta conta é do servidor.
  function posicionar(t, sgvs) {
    comMills(t);
    t.eventType = t.eventType || '';
    var minutos = Number(t.duration);
    if (minutos > 0) t.endmills = t.mills + minutos * MIN;
    if (t.glucose && !isNaN(t.glucose)) { if (t.units === 'mmol') t.mmol = Math.min(Number(t.glucose), 22); else t.mgdl = Math.min(Number(t.glucose), 396); return t; }
    var antes = 0, depois = 0;
    for (var i = 0; i < sgvs.length; i++) { if (sgvs[i].mgdl < 39) continue; if (sgvs[i].mills <= t.mills) antes = sgvs[i].mgdl; if (sgvs[i].mills >= t.mills) { depois = sgvs[i].mgdl; break; } }
    t.mgdl = Math.round(antes && depois ? (antes + depois) / 2 : antes || depois) || 180;
    return t;
  }

  function carregar(parcial) {
    return pedir('/api/nuvem/completo').then(function (c) {
      limites = c.limites; acesso = c.pode; status = c.devicestatus.map(comMills);
      var sgvs = c.sgvs.map(glicemia);
      ultima = sgvs[sgvs.length - 1] || null;
      dados.contar('dataUpdate', { delta: false, lastUpdated: Date.now(), sgvs: sgvs, mbgs: c.mbgs, cals: c.cals, treatments: c.treatments.map(function (t) { return posicionar(t, sgvs); }), profiles: c.profiles, devicestatus: status, dbstats: c.dbstats });
      avaliar(); if (!parcial) conectar();
    });
  }
  function recarregar() { clearTimeout(recarga); recarga = setTimeout(function () { carregar(true).catch(function () { /* tenta no próximo aviso */ }); }, 400); }

  function conectar() {
    if (ws && ws.readyState <= 1) return;
    var meu = ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/nuvem/ao-vivo');
    meu.onopen = function () { meu.send(JSON.stringify({ senha: senha })); };
    meu.onmessage = function (e) {
      if (e.data === 'pong') return;
      var m = JSON.parse(e.data);
      if (m.tipo === 'conectado') tentativas = 0;
      if (m.tipo === 'glicemias') {
        var novas = m.itens.map(glicemia).sort(function (a, b) { return a.mills - b.mills; }), nova = novas[novas.length - 1];
        if (!ultima || nova.mills >= ultima.mills) ultima = nova;
        dados.contar('dataUpdate', { delta: true, lastUpdated: Date.now(), sgvs: novas }); avaliar();
      }
      if (m.tipo === 'status') { status = status.concat(m.itens.map(comMills)).filter(function (s) { return s.mills > Date.now() - DIA; }).slice(-60); dados.contar('dataUpdate', { delta: true, lastUpdated: Date.now(), devicestatus: status }); }
      if (m.tipo === 'tratamentos' || m.tipo === 'config' || m.tipo === 'perfil') recarregar();
    };
    meu.onclose = function (e) {
      if (ws !== meu) return;
      ws = null; if (e.code !== 4001) depois();
    };
  }
  // Espera cada vez mais, para uma falha não gastar a cota de pedidos.
  function depois() { setTimeout(function () { if (!ws && aberta && !document.hidden) carregar().catch(depois); }, Math.min(15, Math.pow(2, tentativas++)) * MIN); }
  setInterval(function () { if (ws && ws.readyState === 1) ws.send('ping'); }, 50000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && aberta && !ws) { tentativas = 0; carregar().catch(depois); } });

  // ---------- Alarmes de alta e baixa, com as mesmas regras do Nightscout ----------
  // No oficial, quem decide é o servidor. Aqui é a própria página: só tocam com ela aberta.
  var estado = { 1: { em: 0, silencio: 0, tocou: false }, 2: { em: 0, silencio: 0, tocou: false } };
  function silenciar(nivel, tempo) {
    var a = estado[nivel]; if (!a || Date.now() < a.em + a.silencio) return;
    a.em = Date.now(); a.silencio = tempo || 30 * MIN; a.tocou = false;
    if (nivel === 2) silenciar(1, tempo);
  }
  function avaliar() {
    if (!ultima || !limites || !aberta) return;
    var v = ultima.mgdl, nivel = 0, titulo, evento;
    if (v > 39 && Date.now() - ultima.mills < 10 * MIN) {
      if (v > limites.bgHigh) { nivel = 2; titulo = 'Urgente: muito alta'; evento = 'high'; } else if (v > limites.bgTargetTop) { nivel = 1; titulo = 'Aviso: alta'; evento = 'high'; }
      if (v < limites.bgLow) { nivel = 2; titulo = 'Urgente: muito baixa'; evento = 'low'; } else if (v < limites.bgTargetBottom) { nivel = 1; titulo = 'Aviso: baixa'; evento = 'low'; }
    }
    if (nivel) {
      var a = estado[nivel];
      if (Date.now() <= a.em + a.silencio) return;
      a.tocou = true;
      alarmes.contar(nivel === 2 ? 'urgent_alarm' : 'alarm', { level: nivel, title: titulo, message: 'Glicemia: ' + v + ' mg/dL', eventName: evento, group: 'default', plugin: { name: 'simplealarms', label: 'Simple Alarms', pluginType: 'notification' }, timestamp: Date.now() });
    } else if (estado[1].tocou || estado[2].tocou) {
      silenciar(2, 1); silenciar(1, 1); estado[1].tocou = estado[2].tocou = false;
      alarmes.contar('clear_alarm', { clear: true, title: 'All Clear', message: '', group: 'default' });
    }
  }
  setInterval(avaliar, MIN);

  // ---------- Editar pelo gráfico ----------
  var fila = Promise.resolve();
  function mudar(id, como) {
    fila = fila.then(function () { return pedir('/api/v1/treatments/' + encodeURIComponent(id)); }).then(function (l) { if (!l[0]) throw new Error('não achei'); como(l[0]); return pedir('/api/v1/treatments', { method: 'PUT', corpo: l[0] }); });
    var esta = fila; fila = fila.catch(function () { /* a próxima edição segue */ });
    return esta;
  }
  function responder(p, f) { p.then(function () { if (f) f({ result: 'success' }); }, function () { if (f) f({ result: 'error' }); }); }

  dados.emit = function (nome, m, f) {
    if (nome === 'authorize') {
      // Vem a senha guardada ou a ficha de quem abriu com ?token=. O servidor diz o que cada um pode.
      senha = m && (m.secret || m.token) || null; aberta = true;
      carregar().then(function () { if (f) f(acesso); }, function (e) {
        if (e.message === 'senha') { senha = null; aberta = false; if (f) f({ read: false, write: false, write_treatment: false }); } else if (e.message !== 'cota') { console.error(e); depois(); }
      });
    } else if (nome === 'loadRetro') { dados.contar('retroUpdate', { devicestatus: status }); if (f) f({ result: 'success' });
    } else if (m && m.collection !== 'treatments') { if (f) f({ result: 'Not permitted' });
    } else if (nome === 'dbUpdate') responder(mudar(m._id, function (t) { for (var k in m.data) t[k] = m.data[k]; }), f);
    else if (nome === 'dbUpdateUnset') responder(mudar(m._id, function (t) { for (var k in m.data) delete t[k]; }), f);
    else if (nome === 'dbRemove') responder(pedir('/api/v1/treatments/' + encodeURIComponent(m._id), { method: 'DELETE' }), f);
    else if (nome === 'dbAdd') pedir('/api/v1/treatments', { method: 'POST', corpo: m.data }).then(function (l) { if (f) f(l); }, function () { if (f) f([]); });
    return dados;
  };
  alarmes.emit = function (nome, m, grupo, tempo) {
    if (nome === 'subscribe' && typeof grupo === 'function') grupo({ success: true, message: 'Subscribed for alarms' });
    if (nome === 'ack' && grupo === 'default') { silenciar(m, tempo); alarmes.contar('clear_alarm', { clear: true, title: 'All Clear', message: '', group: grupo }); }
    return alarmes;
  };

  window.io = { connect: function (canal) { var c = canal === '/alarm' ? alarmes : dados; setTimeout(function () { c.contar('connect'); }, 0); return c; } };
})();
