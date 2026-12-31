import { DurableObject } from 'cloudflare:workers';
import { PAPEIS, TUDO, comToken, identificar, pode, resumoDoAcesso } from './acesso.js';
import {
  DIA, SETAS, TENDENCIA, ErroPedido, abrirEntrada, blocoVazio, diaDe, emMs, hashDaSenha, janela, normalizarEntrada, novoId, passa, porNoBloco,
} from './formato.js';
import { configInicial, limitesDe, papeisPadrao } from './oficial.js';
import { calcular, resumoDe } from './relatorio.js';

export const LIMITES = { gravacoes: 100_000, leituras: 5_000_000, pedidos: 100_000 };
const ESPERA_CONTADOR = 10_000; // junta o uso de 10 s em uma única gravação
const MAX_ITENS = 50_000;
const DIAS_NA_MEMORIA = 3;
const FIXOS = ['perfil', 'config', 'auth', 'food']; // guardados no "dia 0"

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
  // quem: só vem quando não é a senha. Aí é o banco que confere o token e os papéis.
  async pedido({ acao, corpo, filtros = [], count, id, contados = 1, exige, quem }) {
    this.contar(contados);
    try {
      const permissoes = quem ? await this.permissoesDe(quem) : TUDO;
      if (exige && !pode(permissoes, exige)) throw new ErroPedido(401, 'Unauthorized');
      return { ok: true, dados: await this[`_${acao}`]({ corpo, filtros, count, id, permissoes, quem }) };
    } catch (e) {
      if (e instanceof ErroPedido) return { ok: false, status: e.status, mensagem: e.message };
      throw e;
    }
  }

  _nada() { return null; }

  // ---------- Pessoas, papéis e tokens ----------
  acessos() { return this.carregar('auth', 0, 0)[0]?.[1] ?? { papeis: [], pessoas: [] }; }
  _papeis() { const l = this.acessos().papeis; return [...l, ...PAPEIS.filter((p) => !l.some((x) => x.name === p.name))].sort((a, b) => a.name.localeCompare(b.name)); }
  async comTokens() { const certa = await hashDaSenha(this.env); return (this.fichas ??= await Promise.all(this.acessos().pessoas.map((p) => comToken(certa, p)))); }
  async _pessoas() { return (await this.comTokens()).map(({ _id, name, accessToken, roles, notes }) => ({ _id, name, accessToken, roles, notes })); }
  async pessoaDe(token) { return token ? (await this.comTokens()).find((p) => (token.includes('-') ? p.accessToken.slice(-16) === token.slice(-16) : p.resumo === token)) ?? null : null; }
  async permissoesDe({ token, padrao = [] }) {
    const p = await this.pessoaDe(token); if (token && !p) return []; // token apagado não ganha nem o acesso padrão
    const papeis = this._papeis(); return [...new Set([...(p?.roles ?? []), ...padrao])].map((n) => papeis.find((x) => x.name === n)?.permissions).filter(Boolean);
  }
  async _ficha({ quem, permissoes }) {
    const p = await this.pessoaDe(quem?.token);
    return { config: this._lerConfig(), permissoes, ...(p ? { accessToken: p.accessToken, sub: p.name, permissionGroups: permissoes } : {}) };
  }
  async guardarAcessos(novo) {
    if (JSON.stringify(novo).length > 200_000 || novo.pessoas.length > 100 || novo.papeis.length > 100) throw new ErroPedido(413, 'Pessoas ou papéis demais.');
    this.gravar('auth', 0, novo); this.fichas = null;
    // Quem perdeu o acesso para de receber na hora
    for (const ws of this.ctx.getWebSockets()) { const a = ws.deserializeAttachment(); if (a?.token && !pode(await this.permissoesDe({ token: a.token, padrao: papeisPadrao(this.env) }), 'api:*:read')) ws.close(4001, 'token'); }
  }
  async gravarAcesso(onde, corpo, id, campos) {
    const atual = this.acessos(), name = String(corpo?.name ?? '').trim().slice(0, 60), _id = id === 'novo' ? novoId(Date.now()) : String(corpo?._id ?? '');
    if (!name) throw new ErroPedido(400, 'A name is required'); if (!/^[0-9a-f]{24}$/.test(_id)) throw new ErroPedido(400, 'Missing _id for update');
    const antes = atual[onde].find((x) => x._id === _id), novo = { _id, name, ...campos(corpo), notes: String(corpo.notes ?? antes?.notes ?? '').slice(0, 500), created_at: antes?.created_at ?? new Date().toISOString() };
    await this.guardarAcessos({ ...atual, [onde]: [...atual[onde].filter((x) => x._id !== _id), novo] });
    return novo;
  }
  async apagarAcesso(onde, id) { const atual = this.acessos(), l = atual[onde].filter((x) => x._id !== id); if (l.length !== atual[onde].length) await this.guardarAcessos({ ...atual, [onde]: l }); return {}; }
  _gravarPessoa({ corpo, id }) { return this.gravarAcesso('pessoas', corpo, id, (c) => ({ roles: palavras(c.roles) })); }
  _gravarPapel({ corpo, id }) { return this.gravarAcesso('papeis', corpo, id, (c) => ({ permissions: palavras(c.permissions) })); }
  _apagarPessoa({ id }) { return this.apagarAcesso('pessoas', id); }
  _apagarPapel({ id }) { return this.apagarAcesso('papeis', id); }

  // ---------- Limpeza (página Admin): apaga o que o filtro pegar, um dia por vez ----------
  _apagarRegistros({ corpo: { tipo, tudo }, filtros, id }) {
    const agora = Date.now(), campos = tipo === 'sgv' ? ['date', 'dateString', 'sysTime'] : ['created_at'];
    if (!tudo && !id && !filtros.some((f) => campos.includes(f.campo) && /^\$(lt|gt)e?$/.test(f.op))) throw new ErroPedido(400, 'Diga o período que quer apagar.');
    const { de, ate } = tudo || (id && tipo !== 'sgv') ? { de: 0, ate: agora + 10 * DIA } : id ? { de: parseInt(id.slice(0, 12), 16), ate: parseInt(id.slice(0, 12), 16) } : janela(filtros, campos, 0, agora, 3650 * DIA);
    const dias = this.sql('SELECT dia FROM bloco WHERE tipo = ? AND dia >= ? AND dia <= ?', tipo, Math.max(0, diaDe(de)), Math.min(1e6, diaDe(ate))); let n = 0;
    try {
      this.ctx.storage.transactionSync(() => {
        for (const { dia } of dias) {
          const b = JSON.parse(this.sql('SELECT dados FROM bloco WHERE tipo = ? AND dia = ?', tipo, dia)[0].dados), antes = tipo === 'sgv' ? b.e : b;
          const fica = tudo ? [] : antes.filter((l) => !passa(tipo === 'sgv' ? abrirEntrada(dia, b, l) : l, filtros));
          if (fica.length === antes.length) continue;
          n += antes.length - fica.length;
          if (fica.length) this.sql('UPDATE bloco SET dados = ? WHERE tipo = ? AND dia = ?', JSON.stringify(tipo === 'sgv' ? { ...b, e: fica } : fica), tipo, dia); else this.sql('DELETE FROM bloco WHERE tipo = ? AND dia = ?', tipo, dia);
        }
      });
    } finally { this.blocos.clear(); this.desde.clear(); } // relê do banco no próximo pedido
    if (n) this.avisar({ tipo: 'config' }); // as páginas abertas recarregam tudo
    return { n, deletedCount: n, ok: 1 };
  }

  // ---------- Alimentos (editor da página oficial) ----------
  _alimentos({ corpo } = {}) {
    const l = this.carregar('food', 0, 0)[0]?.[1] ?? [];
    if (corpo?.quais === 'regular') return l.filter((f) => f.type === 'food');
    if (corpo?.quais === 'quickpicks') return l.filter((f) => f.type === 'quickpick' && String(f.hidden) !== 'true').sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0));
    return l;
  }
  _gravarAlimentos({ corpo }) {
    const lista = [...this._alimentos()], saida = [];
    for (const o of [].concat(corpo ?? [])) {
      if (!o || typeof o !== 'object') throw new ErroPedido(400, 'Alimento em formato inválido.');
      const novo = { ...o, _id: /^[0-9a-f]{24}$/.test(o._id ?? '') ? o._id : novoId(Date.now()), created_at: o.created_at ?? new Date().toISOString() }, i = lista.findIndex((f) => f._id === novo._id);
      if (i >= 0) lista[i] = novo; else lista.push(novo); saida.push(novo);
    }
    if (JSON.stringify(lista).length > 1_000_000) throw new ErroPedido(413, 'Alimentos demais.');
    this.gravar('food', 0, lista); return saida;
  }
  _apagarAlimento({ id }) { const l = this._alimentos(), fica = l.filter((f) => f._id !== id); if (fica.length !== l.length) this.gravar('food', 0, fica); return {}; }

  _cota() {
    const dias = this.sql('SELECT dia, w, r, p FROM uso ORDER BY dia DESC LIMIT 8').filter((d) => d.dia !== this.uso.dia);
    return { ...this.cota(), diasAnteriores: dias.map((d) => ({ fim: (d.dia + 1) * DIA, gravacoes: d.w, leituras: d.r, pedidos: d.p })) };
  }

  // ---------- Glicemias ----------
  _lerGlicemias({ filtros, count = 10, id }) {
    const agora = Date.now(), doId = id ? parseInt(id.slice(0, 12), 16) : 0; // o número da glicemia traz o horário dela
    const { de, ate } = id ? { de: doId, ate: Math.min(doId, agora + DIA) } : janela(filtros, ['date', 'dateString', 'sysTime'], 4 * DIA, agora);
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
    const { de, ate } = porId ? { de: 0, ate: Date.now() + 2 * DIA } : janela(filtros, ['created_at', 'timestamp', 'date', 'mills'], 4 * DIA, Date.now(), 3650 * DIA);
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
  _podarPerfis({ count }) {
    if (!(Number.isInteger(count) && count >= 10 && count <= 10000)) throw new ErroPedido(400, 'Diga quantos perfis manter, de 10 a 10000.');
    const antes = this.perfis(), l = this._lerPerfil({ count }), n = antes.length - l.length;
    if (n > 0) { this.gravar('perfil', 0, l); this.avisar({ tipo: 'perfil' }); }
    return { n, deletedCount: n, ok: 1 };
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
  // Sem nada salvo na página, valem as variáveis (BG_TARGET_BOTTOM, BG_TARGET_TOP, CUSTOM_TITLE).
  _lerConfig() { const salvo = this.carregar('config', 0, 0)[0]?.[1]; return { ...configInicial(this.env), ...(salvo ? { ...salvo, salva: true } : {}) }; }
  _gravarConfig({ corpo }) {
    const nome = String(corpo?.nome ?? '').trim().slice(0, 30), baixa = Number(corpo?.baixa), alta = Number(corpo?.alta);
    if (!(baixa >= 60 && baixa <= 100) || !(alta >= 120 && alta <= 250)) throw new ErroPedido(400, 'Use de 60 a 100 no limite de baixo e de 120 a 250 no de cima.');
    const novo = { nome, baixa: Math.round(baixa), alta: Math.round(alta) };
    this.gravar('config', 0, novo);
    this.avisar({ tipo: 'config' });
    return { ...novo, salva: true };
  }

  // ---------- Relatório: as contas ficam aqui, a página recebe só o resumo ----------
  // Um dia por vez, direto do banco, sem encher a memória: um relatório longo não pode pesar.
  *porDia(tipo, de, ate) {
    const c = this.ctx.storage.sql.exec('SELECT dia, dados FROM bloco WHERE tipo = ? AND dia >= ? AND dia <= ? ORDER BY dia', tipo, de, ate);
    for (const l of c) yield [l.dia, JSON.parse(l.dados)];
    this.uso.r += c.rowsRead;
  }

  _relatorio({ corpo }) {
    const agora = Date.now(), fuso = Math.max(-840, Math.min(840, corpo.fuso || 0)), local = fuso * 60_000, faixa = this._lerConfig();
    let dias = [1, 7, 14, 30, 90].includes(corpo.dias) ? corpo.dias : 14, ate = agora;
    // 24 h corridas, ou dias inteiros contando hoje, a partir da meia-noite de quem está vendo
    let de = dias === 1 ? ate - DIA : (diaDe(ate + local) - dias + 1) * DIA - local;
    if (corpo.de || corpo.ate) { // datas escolhidas pela pessoa
      const [a, b] = [corpo.de, corpo.ate].map((d) => (/^\d{4}-\d\d-\d\d$/.test(d ?? '') ? Date.parse(d + 'T00:00:00Z') / DIA : NaN));
      if (!(a <= b)) throw new ErroPedido(400, 'Confira as datas: a primeira precisa vir antes da última.');
      if (b - a >= 90) throw new ErroPedido(400, 'Escolha no máximo 90 dias.');
      if (a * DIA - local > agora) throw new ErroPedido(400, 'A primeira data ainda não chegou.');
      dias = b - a + 1; de = a * DIA - local; ate = Math.min(agora, (b + 1) * DIA - local - 1);
    }
    const blocos = (x, y) => this.porDia('sgv', diaDe(x), diaDe(y)), antes = de - dias * DIA, listas = this.porDia('trat', diaDe(de), diaDe(ate));
    const r = calcular({ blocos: blocos(de, ate), tratamentos: (function* () { for (const [, l] of listas) yield* l; })(), de, ate, fuso, faixa });
    return { ...r, periodo: dias, anterior: resumoDe({ blocos: blocos(antes, de - 1), de: antes, ate: de - 1, faixa }) };
  }

  // ---------- Página oficial do Nightscout ----------
  // Tudo de que a página oficial precisa, em um pedido só.
  _completo({ permissoes }) {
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
    const r = { sgvs, mbgs, cals, treatments: treatments.reverse(), profiles: this._lerPerfil({ count: 1 }), devicestatus: this._lerStatus({ filtros: [], count: 60 }).reverse(), dbstats: { dataSize: bytes, indexSize: 0 }, limites: limitesDe(this.env, config), pode: resumoDoAcesso(permissoes) };
    this.esquecerAntigos();
    return r;
  }

  // ---------- Resumos ----------
  _painel({ permissoes }) {
    const agora = Date.now(), glicemias = [];
    for (const [dia, b] of this.carregar('sgv', diaDe(agora) - 1, diaDe(agora) + 1)) {
      for (const l of b.e) if (!l[4] && dia * DIA + l[0] > agora - DIA) { const o = abrirEntrada(dia, b, l); glicemias.push([o.date, o.sgv, o.direction]); }
    }
    glicemias.sort((a, b) => a[0] - b[0]);
    const celular = this._lerStatus({ filtros: [], count: 5 }).find((s) => s.uploaderBattery !== undefined || s.uploader?.battery !== undefined);
    return {
      glicemias, bateria: celular ? celular.uploaderBattery ?? celular.uploader.battery : null,
      tratamentos: this._lerTratamentos({ filtros: [], count: 200 }).filter((t) => Date.parse(t.created_at) > agora - DIA),
      pode: { anotar: pode(permissoes, 'api:treatments:create'), apagar: pode(permissoes, 'api:treatments:delete'), ajustar: pode(permissoes, 'nuvem:config:update') },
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
    let m = {}; try { m = JSON.parse(texto) ?? {}; } catch { /* formato errado */ }
    const certa = await hashDaSenha(this.env), quem = certa ? await identificar(certa, { segredo: String(m.senha ?? ''), token: String(m.token ?? '') }) : { errado: true };
    if (!quem.errado && (quem.admin || pode(await this.permissoesDe({ token: quem.token, padrao: papeisPadrao(this.env) }), 'api:*:read'))) {
      ws.serializeAttachment({ ok: true, ...(quem.token ? { token: quem.token } : {}) });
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

// Lista de papéis ou permissões: a página Admin manda uma lista; quem usa a API pode mandar um texto.
const palavras = (v) => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[;,\s]+/)).map((x) => String(x).trim().slice(0, 80)).filter(Boolean))].slice(0, 50);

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
