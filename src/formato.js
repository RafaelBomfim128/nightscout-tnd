// Funções puras: datas, filtros do Nightscout e formato das glicemias.
export const DIA = 86_400_000;
export const diaDe = (ms) => Math.floor(ms / DIA);
const DIRECOES = ['NONE', 'DoubleUp', 'SingleUp', 'FortyFiveUp', 'Flat', 'FortyFiveDown', 'SingleDown', 'DoubleDown', 'NOT COMPUTABLE', 'RATE OUT OF RANGE'];

export class ErroPedido extends Error {
  constructor(status, mensagem) { super(mensagem); this.status = status; }
}

export function sha1(texto) {
  return crypto.subtle.digest('SHA-1', new TextEncoder().encode(texto))
    .then((b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join(''));
}

// A senha pode vir inteira (API_SECRET) ou só o SHA-1 dela (API_SECRET_HASH, usado pelo criador).
export async function hashDaSenha(env) {
  if (/^[0-9a-f]{40}$/.test(env.API_SECRET_HASH ?? '')) return env.API_SECRET_HASH;
  return env.API_SECRET?.length >= 12 ? sha1(env.API_SECRET) : null;
}

export function iguais(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function emMs(v) {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string' || v === '') return NaN;
  return /^\d{10,}(\.\d+)?$/.test(v) ? Number(v) : Date.parse(v);
}

// ---------- Filtros: find[date][$gte]=... ----------
const OPS = new Set(['$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$in', '$exists']);
export function lerFiltros(pares) {
  const filtros = [];
  for (const [chave, valor] of pares) {
    const m = /^find\[([\w.]+)\](?:\[(\$\w+)\])?(?:\[\d*\])?$/.exec(chave);
    if (!m) { if (chave.startsWith('find')) throw new ErroPedido(400, 'Filtro não reconhecido: ' + chave); continue; }
    const op = m[2] ?? '$eq';
    if (!OPS.has(op)) throw new ErroPedido(400, 'Filtro ainda não disponível: ' + op);
    filtros.push({ campo: m[1], op, valor });
  }
  return filtros;
}

function comparar(doc, texto) {
  if (typeof doc === 'number') return doc - (Number.isNaN(Number(texto)) ? emMs(texto) : Number(texto));
  if (typeof doc === 'boolean') return String(doc) === texto ? 0 : 1;
  const s = String(doc);
  if (/^\d{4}-\d\d-\d\d/.test(s) && /^\d{4}-\d\d/.test(texto)) return Date.parse(s) - Date.parse(texto);
  return s === texto ? 0 : s > texto ? 1 : -1;
}

export function passa(doc, filtros) {
  return filtros.every(({ campo, op, valor }) => {
    const v = campo.split('.').reduce((o, k) => o?.[k], doc);
    if (op === '$exists') return (v !== undefined) === (valor !== 'false');
    if (op === '$in') return valor.split(/[|,]/).some((x) => v !== undefined && comparar(v, x) === 0);
    if (v === undefined || v === null) return op === '$ne';
    const re = op === '$eq' && /^\/(.*)\/(i?)$/s.exec(valor); // find[notes]=/texto/i, usado nos relatórios oficiais
    if (re) { try { return new RegExp(re[1], re[2]).test(String(v)); } catch { throw new ErroPedido(400, 'Busca inválida.'); } }
    const c = comparar(v, valor);
    return { $eq: c === 0, $ne: c !== 0, $gt: c > 0, $gte: c >= 0, $lt: c < 0, $lte: c <= 0 }[op];
  });
}

// Descobre o intervalo de dias pedido, para ler só os blocos necessários.
// alem: até onde olhar no futuro quando só o começo foi pedido (a página Admin procura registros com data errada).
export function janela(filtros, campos, padraoMs, agora, alem = 2 * DIA) {
  let de = -Infinity, ate = Infinity, tem = false;
  for (const { campo, op, valor } of filtros) {
    if (!campos.includes(campo)) continue;
    const ms = emMs(valor);
    if (Number.isNaN(ms)) continue;
    if (op === '$gte' || op === '$gt' || op === '$eq') { de = Math.max(de, ms); tem = true; }
    if (op === '$lte' || op === '$lt' || op === '$eq') { ate = Math.min(ate, ms); tem = true; }
  }
  if (!tem) de = agora - padraoMs;
  if (ate === Infinity) ate = agora + (tem ? alem : 2 * DIA);
  return { de, ate };
}

// ---------- Glicemias: bloco de um dia ----------
// { d: [aparelhos], e: [[ms do dia, valor, direção, aparelho, extra?], ...] } sempre em ordem de horário.
export const blocoVazio = () => ({ d: [], e: [] });

export function normalizarEntrada(o, agora) {
  if (!o || typeof o !== 'object') throw new ErroPedido(400, 'Glicemia em formato inválido.');
  let ms = Math.round(emMs(o.date));
  if (Number.isNaN(ms)) ms = Date.parse(o.dateString ?? o.sysTime ?? '');
  if (Number.isNaN(ms)) ms = agora;
  if (ms <= 0 || ms > agora + DIA) throw new ErroPedido(400, 'Glicemia com data inválida. Confira a hora do celular.');
  const tipo = String(o.type ?? (o.mbg !== undefined ? 'mbg' : 'sgv'));
  const valor = Number(tipo === 'cal' ? 0 : o[tipo] ?? o.sgv);
  if (!Number.isFinite(valor)) throw new ErroPedido(400, 'Glicemia sem valor.');
  let extra;
  if (tipo !== 'sgv') {
    extra = { type: tipo };
    if (tipo === 'cal') for (const k of ['slope', 'intercept', 'scale']) if (Number.isFinite(o[k])) extra[k] = o[k];
  }
  return { ms, valor, direcao: String(o.direction ?? 'NONE').slice(0, 30), aparelho: String(o.device ?? 'desconhecido').slice(0, 80), extra };
}

export function porNoBloco(b, n) {
  let ap = b.d.indexOf(n.aparelho);
  if (ap < 0) ap = b.d.push(n.aparelho) - 1;
  const i = DIRECOES.indexOf(n.direcao);
  const nova = [n.ms % DIA, n.valor, i < 0 ? n.direcao : i, ap];
  if (n.extra) nova.push(n.extra);
  const tipo = n.extra?.type;
  let p = b.e.length;
  while (p > 0 && b.e[p - 1][0] > nova[0]) p--;
  for (let k = p - 1; k >= 0 && b.e[k][0] === nova[0]; k--) {
    if (b.e[k][4]?.type !== tipo) continue;
    if (JSON.stringify(b.e[k]) === JSON.stringify(nova)) return false; // repetida: não grava
    b.e[k] = nova;
    return true;
  }
  b.e.splice(p, 0, nova);
  return true;
}

export function abrirEntrada(dia, b, l) {
  const ms = dia * DIA + l[0], iso = new Date(ms).toISOString(), tipo = l[4]?.type ?? 'sgv';
  const o = { _id: idEntrada(ms, tipo), device: b.d[l[3]], date: ms, dateString: iso, sysTime: iso, utcOffset: 0, type: tipo };
  if (tipo === 'sgv') { o.sgv = l[1]; o.direction = typeof l[2] === 'number' ? DIRECOES[l[2]] : l[2]; }
  else if (tipo === 'cal') Object.assign(o, l[4]);
  else o[tipo] = l[1];
  return o;
}
const idEntrada = (ms, tipo) => ms.toString(16).padStart(12, '0') + [...(tipo + '000000')].slice(0, 6).map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');

export function novoId(ms) {
  const r = crypto.getRandomValues(new Uint8Array(8));
  return Math.floor(ms / 1000).toString(16).padStart(8, '0').slice(-8) + [...r].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export function textoEntradas(lista, sep) {
  return lista.map((e) => [e.dateString, e.date, e.sgv, e.direction, e.device].map((v) => (v === undefined ? '' : JSON.stringify(v))).join(sep)).join('\r\n');
}

export const SETAS = { DoubleUp: '⇈', SingleUp: '↑', FortyFiveUp: '↗', Flat: '→', FortyFiveDown: '↘', SingleDown: '↓', DoubleDown: '⇊' };
export const TENDENCIA = { NONE: 0, DoubleUp: 1, SingleUp: 2, FortyFiveUp: 3, Flat: 4, FortyFiveDown: 5, SingleDown: 6, DoubleDown: 7 };
