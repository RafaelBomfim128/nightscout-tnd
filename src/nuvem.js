import { DurableObject } from 'cloudflare:workers';
import {
  DIA, SETAS, TENDENCIA, ErroPedido, abrirEntrada, blocoVazio, diaDe, emMs, iguais, janela, normalizarEntrada, novoId, passa, porNoBloco, sha1,
} from './formato.js';
import { limitesDe } from './oficial.js';
import { calcular } from './relatorio.js';

export const LIMITES = { gravacoes: 100_000, leituras: 5_000_000, pedidos: 100_000 };
const ESPERA_CONTADOR = 10_000; // junta o uso de 10 s em uma única gravação
const MAX_ITENS = 50_000;
const DIAS_NA_MEMORIA = 3;
const FIXOS = ['perfil', 'config']; // guardados no "dia 0"
const CONFIG_PADRAO = { nome: '', baixa: 70, alta: 180 };

// Um Nightscout inteiro. A regra de ouro: cada envio muda UMA linha do banco (o bloco do dia), sem índices.
export class Nuvem extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.blocos = new Map();  // "tipo:dia" -> conteúdo
    this.desde = new Map();   // tipo -> primeiro dia a partir do qual tudo já está na memória
    this.uso = { dia: diaDe(Date.now()), w: 0, r: 0, p: 0 };
    this.sql('CREATE TABLE IF NOT EXISTS bloco(tipo TEXT, dia INTEGER, dados TEXT, PRIMARY KEY(tipo, dia)) WITHOUT ROWID');
    this.sql('CREATE TABLE IF NOT EXISTS uso(dia INTEGER PRIMARY KEY, w INTEGER, r INTEGER, p INTEGER)');
    const salvo = this.sql('SELECT w, r, p FROM uso WHERE dia = ?', this.uso.dia)[0];
    if (salvo) for (const k of ['w', 'r', 'p']) this.uso[k] += salvo[k];
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  sql(comando, ...valores) {
    const cursor = this.ctx.storage.sql.exec(comando, ...valores);
    const linhas = cursor.toArray();
    this.uso.w += cursor.rowsWritten;
    this.uso.r += cursor.rowsRead;
    return linhas;
  }

  // ---------- Contador da cota ----------
  contar(pedidos) {
    const hoje = diaDe(Date.now());
    if (hoje !== this.uso.dia) {
      this.salvarUso();
      this.uso = { dia: hoje, w: 0, r: 0, p: 0 };
      this.faxina = true;
    }
    this.uso.p += pedidos;
    this.timer ??= setTimeout(() => { this.timer = undefined; this.salvarUso(); }, ESPERA_CONTADOR);
  }

  salvarUso() {
    try {
      this.uso.w += 1;
      this.ctx.storage.sql.exec('INSERT INTO uso VALUES(?,?,?,?) ON CONFLICT(dia) DO UPDATE SET w=excluded.w, r=excluded.r, p=excluded.p',
        this.uso.dia, this.uso.w, this.uso.r, Math.round(this.uso.p));
      if (this.faxina) {
        this.faxina = false;
        this.sql('DELETE FROM uso WHERE dia < ?', this.uso.dia - 30);
        this.sql("DELETE FROM bloco WHERE tipo = 'status' AND dia < ? AND dia > ?", this.uso.dia - 2, this.uso.dia - 40);
      }
    } catch (e) { console.warn('contador não salvo:', e.message); }
  }

  cota() {
    const { w, r, p, dia } = this.uso;
    const usado = { gravacoes: w, leituras: r, pedidos: Math.round(p) };
    const porcento = Math.max(...Object.keys(usado).map((k) => (100 * usado[k]) / LIMITES[k]));
    return { usado, limite: LIMITES, porcento: Math.round(porcento * 10) / 10, voltaEm: (dia + 1) * DIA };
  }

  // ---------- Blocos ----------
  ler(tipo, dia, vazio) {
    const chave = `${tipo}:${dia}`;
    if (this.blocos.has(chave)) return this.blocos.get(chave);
    if (dia >= (this.desde.get(tipo) ?? Infinity)) return vazio();
    const linha = this.sql('SELECT dados FROM bloco WHERE tipo = ? AND dia = ?', tipo, dia)[0];
    return linha ? JSON.parse(linha.dados) : vazio();
  }

  carregar(tipo, de, ate) {
    const ja = this.desde.get(tipo) ?? Infinity;
    if (de < ja) {
      for (const l of this.sql('SELECT dia, dados FROM bloco WHERE tipo = ? AND dia >= ? AND dia < ?', tipo, de, ja === Infinity ? Number.MAX_SAFE_INTEGER : ja)) {
        this.blocos.set(`${tipo}:${l.dia}`, JSON.parse(l.dados));
      }
      this.desde.set(tipo, de);
    }
    const dias = [];
    for (const chave of this.blocos.keys()) {
      const [t, d] = chave.split(':');
      if (t === tipo && +d >= de && +d <= ate) dias.push(+d);
    }
    return dias.sort((a, b) => b - a).map((d) => [d, this.blocos.get(`${tipo}:${d}`)]);
  }

  // Depois de uma consulta longa, devolve a memória dos dias antigos.
  esquecerAntigos() {
    const corte = diaDe(Date.now()) - DIAS_NA_MEMORIA;
    for (const [tipo, d] of this.desde) if (d < corte && !FIXOS.includes(tipo)) this.desde.set(tipo, corte);
    for (const chave of this.blocos.keys()) {
      const [t, d] = chave.split(':');
      if (!FIXOS.includes(t) && +d < corte) this.blocos.delete(chave);
    }
  }

  gravar(tipo, dia, dados) {
    try {
      this.sql('INSERT INTO bloco VALUES(?,?,?) ON CONFLICT(tipo, dia) DO UPDATE SET dados = excluded.dados', tipo, dia, JSON.stringify(dados));
      if (dia >= (this.desde.get(tipo) ?? Infinity)) this.blocos.set(`${tipo}:${dia}`, dados);
    } catch (e) {
      this.blocos.clear(); this.desde.clear(); // a memória não pode ficar diferente do banco
      throw e;
    }
  }

  // Várias mudanças de um mesmo envio: ou grava tudo, ou nada.
  gravarTudo(mudancas) {
    try { this.ctx.storage.transactionSync(() => { for (const [t, d, x] of mudancas) this.gravar(t, d, x); }); }
    catch (e) { this.blocos.clear(); this.desde.clear(); throw e; }
  }

  // ---------- Entrada única dos pedidos ----------
  async pedido({ acao, corpo, filtros = [], count, id, contados = 1 }) {
    this.contar(contados);
    try {
      return { ok: true, dados: await this[`_${acao}`]({ corpo, filtros, count, id }) };
    } catch (e) {
      if (e instanceof ErroPedido) return { ok: false, status: e.status, mensagem: e.message };
      throw e;
    }
  }

  _cota() {
    const dias = this.sql('SELECT dia, w, r, p FROM uso ORDER BY dia DESC LIMIT 8').filter((d) => d.dia !== this.uso.dia);
    return { ...this.cota(), diasAnteriores: dias.map((d) => ({ fim: (d.dia + 1) * DIA, gravacoes: d.w, leituras: d.r, pedidos: d.p })) };
  }

  // ---------- Glicemias ----------
  _lerGlicemias({ filtros, count = 10 }) {
    const agora = Date.now();
    const { de, ate } = janela(filtros, ['date', 'dateString', 'sysTime'], 4 * DIA, agora);
    const max = Math.min(count, MAX_ITENS), saida = [];
    // Vai voltando de 30 em 30 dias e para assim que juntar o que foi pedido.
    const primeiro = this.sql("SELECT MIN(dia) d FROM bloco WHERE tipo = 'sgv'")[0]?.d ?? Infinity;
    const menor = Math.max(diaDe(de), primeiro);
    for (let fim = diaDe(ate); fim >= menor && saida.length < max; fim -= 30) {
      for (const [dia, b] of this.carregar('sgv', Math.max(menor, fim - 29), fim)) {
        for (let i = b.e.length - 1; i >= 0 && saida.length < max; i--) {
          const o = abrirEntrada(dia, b, b.e[i]);
          if (passa(o, filtros)) saida.push(o);
        }
      }
    }
    this.esquecerAntigos();
    return saida;
  }

  _gravarGlicemias({ corpo }) {
    const agora = Date.now(), itens = [].concat(corpo ?? []);
    const novas = itens.map((o) => normalizarEntrada(o, agora)); // valida tudo antes de mexer
    this.carregar('sgv', diaDe(agora) - 1, diaDe(agora));
    const mexidos = new Map(), vivas = [];
    for (const n of novas) {
      const dia = diaDe(n.ms);
      const b = mexidos.get(dia)?.b ?? structuredClone(this.ler('sgv', dia, blocoVazio));
      const mudou = porNoBloco(b, n);
      mexidos.set(dia, { b, mudou: mudou || mexidos.get(dia)?.mudou });
      if (mudou && !n.extra && n.ms > agora - DIA) vivas.push([n.ms, n.valor, n.direcao, n.aparelho]);
    }
    this.gravarTudo([...mexidos].filter(([, x]) => x.mudou).map(([dia, x]) => ['sgv', dia, x.b]));
    if (vivas.length) this.avisar({ tipo: 'glicemias', itens: vivas });
    return novas.map((n) => { const b = blocoVazio(); porNoBloco(b, n); return abrirEntrada(diaDe(n.ms), b, b.e[0]); });
  }

  // ---------- Tratamentos ----------
  _lerTratamentos({ filtros, count = 1000 }) {
    const porId = filtros.some((f) => f.campo === '_id' || f.campo === 'uuid' || f.campo === 'identifier');
    const { de, ate } = porId ? { de: 0, ate: Date.now() + 2 * DIA } : janela(filtros, ['created_at', 'timestamp', 'date', 'mills'], 4 * DIA, Date.now());
    const max = Math.min(count, MAX_ITENS), saida = [];
    for (const [, lista] of this.carregar('trat', Math.max(diaDe(de), 0) || 0, diaDe(ate))) {
      for (let i = lista.length - 1; i >= 0 && saida.length < max; i--) if (passa(lista[i], filtros)) saida.push(lista[i]);
    }
    this.esquecerAntigos();
    return saida;
  }

  acharTratamento(id) {
    for (const [dia, lista] of this.carregar('trat', 0, Number.MAX_SAFE_INTEGER)) {
      const i = lista.findIndex((t) => t._id === id);
      if (i >= 0) return { dia, lista, i };
    }
  }

  _gravarTratamentos({ corpo }) {
    const agora = Date.now(), saida = [], mudancas = new Map();
    const lista = (dia) => mudancas.get(dia) ?? structuredClone(this.ler('trat', dia, () => []));
    for (const o of [].concat(corpo ?? []).flatMap(prepararTratamento)) {
      let ms = emMs(o.created_at ?? o.timestamp ?? o.date ?? o.mills ?? agora);
      if (Number.isNaN(ms)) ms = agora;
      const novo = { ...o, created_at: new Date(ms).toISOString() };
      for (const k of ['carbs', 'insulin', 'glucose', 'duration', 'protein', 'fat', 'percent', 'absolute', 'relative', 'rate', 'preBolus', 'splitNow', 'splitExt', 'enteredinsulin', 'targetTop', 'targetBottom']) {
        if (novo[k] === '' || novo[k] === null) delete novo[k];
        else if (typeof novo[k] === 'string' && Number.isFinite(Number(novo[k]))) novo[k] = Number(novo[k]);
      }
      if (JSON.stringify(novo).length > 20_000) throw new ErroPedido(413, 'Tratamento grande demais.');
      const dia = diaDe(ms), l = lista(dia);
      let i = l.findIndex((t) => (o._id ? t._id === o._id : t.created_at === novo.created_at && t.eventType === novo.eventType));
      if (i < 0 && o._id) { // mudou de dia: tira do antigo
        const antigo = this.acharTratamento(o._id);
        if (antigo && antigo.dia !== dia) mudancas.set(antigo.dia, lista(antigo.dia).filter((t) => t._id !== o._id));
      }
      novo._id = o._id ?? l[i]?._id ?? novoId(ms);
      saida.push(novo);
      if (i >= 0) {
        if (mesmoConteudo(l[i], novo)) continue; // repetido: não grava
        l[i] = novo;
      } else l.push(novo);
      l.sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
      mudancas.set(dia, l);
    }
    this.gravarTudo([...mudancas].map(([dia, l]) => ['trat', dia, l]));
    this.esquecerAntigos();
    if (mudancas.size) this.avisar({ tipo: 'tratamentos' });
    return saida;
  }

  _apagarTratamento({ id }) {
    const a = this.acharTratamento(id);
    if (a) { this.gravar('trat', a.dia, a.lista.filter((t) => t._id !== id)); this.avisar({ tipo: 'tratamentos' }); }
    this.esquecerAntigos();
    return { n: a ? 1 : 0, ok: 1 };
  }

  // ---------- Status do celular (guarda só 3 dias) ----------
  _lerStatus({ filtros, count = 10 }) {
    const { de, ate } = janela(filtros, ['created_at'], 2 * DIA, Date.now());
    const saida = [];
    for (const [, lista] of this.carregar('status', Math.max(diaDe(de), diaDe(Date.now()) - 3), diaDe(ate))) {
      for (let i = lista.length - 1; i >= 0 && saida.length < count; i--) if (passa(lista[i], filtros)) saida.push(lista[i]);
    }
    return saida;
  }

  _gravarStatus({ corpo }) {
    const agora = Date.now(), dia = diaDe(agora), lista = [...this.ler('status', dia, () => [])], saida = [];
    let mudou = false;
    for (const o of [].concat(corpo ?? [])) {
      if (!o || typeof o !== 'object') throw new ErroPedido(400, 'Status em formato inválido.');
      const ms = emMs(o.created_at);
      const novo = { ...o, created_at: new Date(Number.isNaN(ms) ? agora : ms).toISOString() };
      if (JSON.stringify(novo).length > 20_000) throw new ErroPedido(413, 'Status grande demais.');
      novo._id = o._id ?? novoId(agora);
      saida.push(novo);
      if (Date.parse(novo.created_at) < agora - 2 * DIA) continue; // atrasado demais para servir
      if (lista.some((s) => s.created_at === novo.created_at && s.device === novo.device)) continue;
      lista.push(novo); mudou = true;
    }
    if (mudou) { this.gravar('status', dia, lista.slice(-60)); this.avisar({ tipo: 'status', itens: saida }); }
    return saida;
  }

  // ---------- Perfil ----------
  perfis() { return this.carregar('perfil', 0, 0)[0]?.[1] ?? []; }
  _lerPerfil({ filtros = [], count = 50, corpo } = {}) {
    const l = this.perfis().filter((p) => passa(p, filtros)).sort((a, b) => (Date.parse(b.startDate) || 0) - (Date.parse(a.startDate) || 0));
    return (corpo?.crescente ? l.reverse() : l).slice(0, count);
  }
  _apagarPerfil({ id }) {
    const antes = this.perfis(), l = antes.filter((p) => p._id !== id);
    if (l.length !== antes.length) { this.gravar('perfil', 0, l); this.avisar({ tipo: 'perfil' }); }
    return { n: antes.length - l.length, ok: 1 };
  }
  _gravarPerfil({ corpo }) {
    const atuais = [...this.perfis()], saida = [];
    for (const o of [].concat(corpo ?? [])) {
      if (!o || typeof o !== 'object') throw new ErroPedido(400, 'Perfil em formato inválido.');
      const novo = { ...o, _id: o._id ?? novoId(Date.now()), created_at: o.created_at ?? new Date().toISOString() };
      const i = atuais.findIndex((p) => p._id === novo._id);
      if (i >= 0) atuais[i] = novo; else atuais.unshift(novo);
      saida.push(novo);
    }
    const lista = atuais.slice(0, 50);
    if (JSON.stringify(lista).length > 1_000_000) throw new ErroPedido(413, 'Perfil grande demais.');
    this.gravar('perfil', 0, lista);
    this.avisar({ tipo: 'perfil' });
    return saida;
  }

  // ---------- Ajustes da página ----------
  _lerConfig() { return { ...CONFIG_PADRAO, ...this.carregar('config', 0, 0)[0]?.[1] }; }
  _gravarConfig({ corpo }) {
    const nome = String(corpo?.nome ?? '').trim().slice(0, 30), baixa = Number(corpo?.baixa), alta = Number(corpo?.alta);
    if (!(baixa >= 60 && baixa <= 100) || !(alta >= 120 && alta <= 250)) throw new ErroPedido(400, 'Use de 60 a 100 no limite de baixo e de 120 a 250 no de cima.');
    const novo = { nome, baixa: Math.round(baixa), alta: Math.round(alta) };
    this.gravar('config', 0, novo);
    this.avisar({ tipo: 'config' });
    return novo;
  }

  // ---------- Relatório: as contas ficam aqui, a página recebe só o resumo ----------
  _relatorio({ corpo }) {
    const dias = [1, 7, 14, 30, 90].includes(corpo.dias) ? corpo.dias : 14, fuso = Math.max(-840, Math.min(840, corpo.fuso || 0));
    const ate = Date.now(), local = fuso * 60_000;
    // 24 h corridas, ou dias inteiros contando hoje, a partir da meia-noite de quem está vendo
    const de = dias === 1 ? ate - DIA : (diaDe(ate + local) - dias + 1) * DIA - local;
    const r = calcular({
      blocos: this.carregar('sgv', diaDe(de), diaDe(ate)), tratamentos: this.carregar('trat', diaDe(de), diaDe(ate)).flatMap(([, l]) => l),
      de, ate, fuso, faixa: this._lerConfig(),
    });
    this.esquecerAntigos();
    return { ...r, periodo: dias };
  }

  // ---------- Página oficial do Nightscout ----------
  _ajustesOficiais() {
    const tipos = { 'Site Change': 'cage', 'Sensor Change': 'sage', 'Sensor Start': 'sage', 'Insulin Change': 'iage', 'Pump Battery Change': 'bage' }, trocas = new Set(), hoje = diaDe(Date.now());
    for (const [, lista] of this.carregar('trat', hoje - 62, hoje + 1)) for (const t of lista) if (tipos[t.eventType]) trocas.add(tipos[t.eventType]);
    this.esquecerAntigos();
    return { config: this._lerConfig(), temPerfil: this.perfis().some((p) => p.store && Object.keys(p.store).length > 0), trocas: [...trocas] };
  }

  // Tudo de que a página oficial precisa, em um pedido só.
  _completo() {
    const agora = Date.now(), sgvs = [], mbgs = [], cals = [];
    for (const [dia, b] of this.carregar('sgv', diaDe(agora) - 2, diaDe(agora) + 1).reverse()) {
      for (const l of b.e) {
        const ms = dia * DIA + l[0]; if (ms < agora - 2 * DIA) continue;
        const o = abrirEntrada(dia, b, l);
        if (o.type === 'sgv') sgvs.push([ms, o.sgv, o.direction, o.device]);
        else if (o.type === 'mbg') mbgs.push({ _id: o._id, mgdl: o.mbg, mills: ms, device: o.device, type: 'mbg' });
        else if (o.type === 'cal') cals.push({ mills: ms, scale: o.scale, intercept: o.intercept, slope: o.slope, type: 'cal' });
      }
    }
    // 2 dias e meio de tratamentos, mais a última troca de cada item (sensor, cateter...) nos últimos 62 dias
    const falta = new Set(['Sensor Start', 'Sensor Change', 'Sensor Stop', 'Site Change', 'Insulin Change', 'Pump Battery Change', 'Profile Switch']), treatments = [];
    for (const [, lista] of this.carregar('trat', diaDe(agora) - 62, diaDe(agora) + 1)) {
      for (let i = lista.length - 1; i >= 0; i--) {
        const t = lista[i], troca = falta.has(t.eventType) && Date.parse(t.created_at) <= agora && !(t.eventType === 'Profile Switch' && t.duration > 0);
        if (troca) falta.delete(t.eventType);
        if (troca || Date.parse(t.created_at) > agora - 2.5 * DIA) treatments.push(t);
      }
    }
    const bytes = this.ctx.storage.sql.databaseSize, config = this._lerConfig();
    const r = { sgvs, mbgs, cals, treatments: treatments.reverse(), profiles: this._lerPerfil({ count: 1 }), devicestatus: this._lerStatus({ filtros: [], count: 60 }).reverse(), dbstats: { dataSize: bytes, indexSize: 0 }, limites: limitesDe(config) };
    this.esquecerAntigos();
    return r;
  }

  // ---------- Resumos ----------
  _painel() {
    const agora = Date.now(), glicemias = [];
    for (const [dia, b] of this.carregar('sgv', diaDe(agora) - 1, diaDe(agora) + 1)) {
      for (const l of b.e) if (!l[4] && dia * DIA + l[0] > agora - DIA) { const o = abrirEntrada(dia, b, l); glicemias.push([o.date, o.sgv, o.direction]); }
    }
    glicemias.sort((a, b) => a[0] - b[0]);
    const celular = this._lerStatus({ filtros: [], count: 5 }).find((s) => s.uploaderBattery !== undefined || s.uploader?.battery !== undefined);
    return {
      glicemias, bateria: celular ? celular.uploaderBattery ?? celular.uploader.battery : null,
      tratamentos: this._lerTratamentos({ filtros: [], count: 200 }).filter((t) => Date.parse(t.created_at) > agora - DIA),
      config: this._lerConfig(), cota: this.cota(), diasAnteriores: this._cota().diasAnteriores,
    };
  }

  _propriedades() {
    const ult = this._lerGlicemias({ filtros: [{ campo: 'type', op: '$eq', valor: 'sgv' }], count: 30 });
    const a = ult[0], b = ult.find((e) => a && a.date - e.date >= 4.5 * 60_000 && a.date - e.date < 16 * 60_000);
    const dif = a && b ? Math.round((a.sgv - b.sgv) / ((a.date - b.date) / 300_000)) : null;
    const bytes = this.ctx.storage.sql.databaseSize, mb = bytes / 1048576;
    const p = { dbsize: { value: Math.round(mb / 10.24), display: `${Math.round(mb / 10.24)}%`, status: 'current', totalDataSize: mb, dataPercentage: mb / 10.24, details: { maxSize: 1024, dataSize: mb } } };
    if (a) {
      p.bgnow = { mean: a.sgv, last: a.sgv, mills: a.date, sgvs: [{ _id: a._id, mgdl: a.sgv, mills: a.date, device: a.device, direction: a.direction, type: 'sgv', scaled: a.sgv }] };
      p.direction = { display: a.direction, value: a.direction, label: SETAS[a.direction] ?? '-', entity: '' };
    }
    if (dif !== null) p.delta = { absolute: a.sgv - b.sgv, elapsedMins: (a.date - b.date) / 60_000, interpolated: false, mean5MinsAgo: a.sgv - dif, mgdl: dif, scaled: dif, display: (dif >= 0 ? '+' : '') + dif, times: { recent: a.date, previous: b.date } };
    return p;
  }

  _pebble({ count = 1 }) {
    const p = this._propriedades();
    const bateria = this._painelBateria();
    const bgs = this._lerGlicemias({ filtros: [{ campo: 'type', op: '$eq', valor: 'sgv' }], count }).map((e, i) => ({
      sgv: String(e.sgv), trend: TENDENCIA[e.direction] ?? 0, direction: e.direction, datetime: e.date,
      ...(i === 0 ? { bgdelta: p.delta?.mgdl ?? 0, ...(bateria != null ? { battery: String(bateria) } : {}) } : {}),
    }));
    return { status: [{ now: Date.now() }], bgs, cals: [] };
  }
  _painelBateria() {
    const s = this._lerStatus({ filtros: [], count: 1 })[0];
    return s?.uploaderBattery ?? s?.uploader?.battery ?? null;
  }

  // ---------- Página aberta: ao vivo, sem gravar nada ----------
  async fetch(pedido) {
    this.contar(Number(pedido.headers.get('x-contados')) || 1);
    if (this.ctx.getWebSockets().length >= 50) return new Response('Muitas páginas abertas', { status: 429 });
    const { 0: fora, 1: dentro } = new WebSocketPair();
    this.ctx.acceptWebSocket(dentro);
    dentro.serializeAttachment({ ok: false, em: Date.now() });
    return new Response(null, { status: 101, webSocket: fora });
  }

  async webSocketMessage(ws, texto) {
    this.contar(1 / 20);
    if (ws.deserializeAttachment()?.ok) return;
    let senha; try { senha = JSON.parse(texto).senha; } catch { /* formato errado */ }
    if (this.env.API_SECRET && iguais(senha, await sha1(this.env.API_SECRET))) {
      ws.serializeAttachment({ ok: true });
      ws.send(JSON.stringify({ tipo: 'conectado', cota: this.cota() }));
    } else ws.close(4001, 'senha');
  }
  webSocketClose() {}
  webSocketError() {}

  avisar(msg) {
    const texto = JSON.stringify({ ...msg, cota: this.cota() });
    for (const ws of this.ctx.getWebSockets()) {
      if (!ws.deserializeAttachment()?.ok) continue;
      try { ws.send(texto); } catch { /* página já fechada */ }
    }
  }
}

// Regras do Nightscout para o formulário de tratamentos: horário do evento e carboidrato de pré-bolus.
function prepararTratamento(o) {
  if (!o || typeof o !== 'object') throw new ErroPedido(400, 'Tratamento em formato inválido.');
  const { eventTime, ...t } = o;
  if (eventTime) t.created_at = eventTime;
  if (t.eventType === 'Announcement') t.isAnnouncement = true;
  for (const k of ['targetTop', 'targetBottom', 'carbs', 'insulin', 'percent', 'relative', 'notes', 'preBolus', 'glucose']) if (t[k] === '' || t[k] === '0' || t[k] === 0) delete t[k];
  const pre = Number(t.preBolus), ms = emMs(t.created_at);
  if (!pre || !t.carbs || Number.isNaN(ms) || t._id) return [t];
  const depois = { created_at: new Date(ms + pre * 60_000).toISOString(), eventType: t.eventType, carbs: t.carbs, ...(t.notes ? { notes: t.notes } : {}), ...(t.enteredBy ? { enteredBy: t.enteredBy } : {}) };
  delete t.carbs;
  return [t, depois];
}

function mesmoConteudo(a, b) {
  const chaves = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...chaves].every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
}
