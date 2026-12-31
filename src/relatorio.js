// Contas dos relatórios. Funções puras: recebem os blocos, em ordem de dia, e devolvem só os resumos.
import { DIA, diaDe } from './formato.js';

const MIN = 60_000, PASSO = 5 * MIN; // uma leitura a cada 5 min no máximo, para dois apps não pesarem em dobro
const QUARTO = 15 * MIN, PAUSA = 30 * MIN;
const arred = (n, casas = 0) => Math.round(n * 10 ** casas) / 10 ** casas;
const vazio = () => ({ n: 0, soma: 0, quad: 0, muitoBaixo: 0, baixo: 0, alvo: 0, alto: 0, muitoAlto: 0, estreita: 0, min: Infinity, max: -Infinity, quartos: new Set() });

export function percentil(ordenada, p) {
  const i = (ordenada.length - 1) * p, a = Math.floor(i), b = Math.ceil(i);
  return ordenada[a] + (ordenada[b] - ordenada[a]) * (i - a);
}

function somar(r, v, ms, faixa) {
  r.n++; r.soma += v; r.quad += v * v; r.min = Math.min(r.min, v); r.max = Math.max(r.max, v);
  r[v < Math.min(54, faixa.baixa) ? 'muitoBaixo' : v < faixa.baixa ? 'baixo' : v <= faixa.alta ? 'alvo' : v <= Math.max(250, faixa.alta) ? 'alto' : 'muitoAlto']++;
  if (v >= 70 && v <= 140) r.estreita++;
  r.quartos.add(Math.floor(ms / QUARTO));
}

function resumir(r) {
  if (!r.n) return null;
  const media = r.soma / r.n, desvio = Math.sqrt(Math.max(0, r.quad / r.n - media * media)), pct = (k) => arred((100 * r[k]) / r.n, 1);
  return {
    leituras: r.n, media: arred(media), desvio: arred(desvio), variacao: arred((100 * desvio) / media, 1), min: r.min, max: r.max,
    muitoBaixo: pct('muitoBaixo'), baixo: pct('baixo'), alvo: pct('alvo'), alto: pct('alto'), muitoAlto: pct('muitoAlto'), estreita: pct('estreita'),
  };
}
function total(r, de, ate) {
  const t = resumir(r);
  if (t) { t.gmi = arred(3.31 + 0.02392 * (r.soma / r.n), 1); t.comDados = Math.min(100, arred((100 * r.quartos.size) / ((ate - de) / QUARTO))); }
  return t;
}

// Só o que vale: dentro do período, sem código de erro do sensor e no máximo uma leitura a cada 5 min.
function* leituras(blocos, de, ate) {
  let ultimo = -1;
  for (const [dia, b] of blocos) for (const l of b.e) {
    const ms = dia * DIA + l[0], v = l[1], passo = Math.floor(ms / PASSO);
    if (l[4] || ms < de || ms > ate || v < 20 || v > 600 || passo === ultimo) continue;
    ultimo = passo; yield [ms, v];
  }
}

// Um episódio dura 15 min ou mais fora do limite e só acaba depois de 15 min de volta.
// Sem leituras por mais de 30 min, ele termina na última leitura conhecida.
export function episodios(fora) {
  const lista = []; let ini = null, ult = 0, volta = null, antes = null;
  const fechar = () => { if (ini !== null && ult - ini + PASSO >= QUARTO) lista.push([ini, ult + PASSO]); ini = volta = null; };
  return {
    ver(ms, v) {
      const t = Math.floor(ms / PASSO) * PASSO;
      if (antes !== null && t - antes > PAUSA) fechar();
      antes = t;
      if (fora(v)) { ini ??= t; ult = t; volta = null; } else if (ini !== null) { volta ??= t; if (t - volta + PASSO >= QUARTO) fechar(); }
    },
    resumo(local) {
      fechar();
      const partes = [0, 0, 0, 0], min = lista.map(([a, b]) => (b - a) / MIN); // madrugada, manhã, tarde, noite
      for (const [a] of lista) partes[Math.floor(new Date(a + local).getUTCHours() / 6)]++;
      return { n: lista.length, media: min.length ? arred(min.reduce((s, x) => s + x, 0) / min.length) : 0, maior: Math.max(0, ...min), partes };
    },
  };
}

// Só os números, para comparar com o período anterior.
export function resumoDe({ blocos, de, ate, faixa }) {
  const r = vazio(); for (const [ms, v] of leituras(blocos, de, ate)) somar(r, v, ms, faixa);
  return total(r, de, ate);
}

// blocos e tratamentos: qualquer coisa que dê para percorrer; fuso: minutos a somar ao horário UTC (Brasília = -180)
export function calcular({ blocos, tratamentos, de, ate, fuso, faixa }) {
  const geral = vazio(), dias = new Map(), horas = Array.from({ length: 24 }, vazio), quartos = Array.from({ length: 96 }, () => []), mapa = Array.from({ length: 7 }, () => horas.map(() => [0, 0])), local = fuso * MIN;
  const passo = ate - de > 31 * DIA ? 15 : 5, baixas = episodios((v) => v < faixa.baixa), altas = episodios((v) => v > faixa.alta);
  for (const [ms, v] of leituras(blocos, de, ate)) {
    const aqui = ms + local, d = diaDe(aqui), quando = new Date(aqui), h = quando.getUTCHours(), minuto = Math.floor((aqui - d * DIA) / MIN);
    if (!dias.has(d)) dias.set(d, { ...vazio(), carbo: 0, insulina: 0, linha: Array.from({ length: 1440 / passo }, () => [0, 0]), notas: [] });
    const r = dias.get(d), casa = mapa[quando.getUTCDay()][h], ponto = r.linha[Math.floor(minuto / passo)];
    somar(geral, v, ms, faixa); somar(r, v, ms, faixa); somar(horas[h], v, ms, faixa);
    quartos[Math.floor(minuto / 15)].push(v); casa[0] += v; casa[1]++; ponto[0] += v; ponto[1]++;
    baixas.ver(ms, v); altas.ver(ms, v);
  }
  for (const t of tratamentos) {
    const ms = Date.parse(t.created_at), dia = diaDe(ms + local), d = dias.get(dia);
    if (!d || ms < de || ms > ate) continue;
    const c = t.carbs > 0 ? t.carbs : 0, i = t.insulin > 0 ? t.insulin : 0;
    d.carbo += c; d.insulina += i;
    if (c || i) d.notas.push([Math.floor((ms + local - dia * DIA) / MIN), arred(c, 1), arred(i, 2)]);
  }
  return {
    de, ate, faixa, passo, total: total(geral, de, ate),
    // Padrão do dia: de meia em meia hora, com as leituras de 30 min para cada lado (5%, 25%, 50%, 75% e 95%)
    curva: Array.from({ length: 48 }, (_, k) => {
      const x = Int16Array.from([-2, -1, 0, 1].flatMap((n) => quartos[(2 * k + n + 96) % 96])).sort();
      return x.length < 5 ? null : [0.05, 0.25, 0.5, 0.75, 0.95].map((p) => arred(percentil(x, p)));
    }),
    faixasPorHora: horas.map((r) => { const x = r.n >= 3 && resumir(r); return x ? [x.muitoBaixo, x.baixo, x.alvo, x.alto, x.muitoAlto] : null; }),
    mapa: mapa.map((linha) => linha.map(([soma, n]) => (n ? arred(soma / n) : null))), // domingo a sábado, por hora
    episodios: { baixas: baixas.resumo(local), altas: altas.resumo(local) },
    dias: [...dias].sort((a, b) => b[0] - a[0]).map(([d, r]) => ({
      data: new Date(d * DIA).toISOString().slice(0, 10), ...resumir(r), carbo: arred(r.carbo, 1), insulina: arred(r.insulina, 2),
      linha: r.linha.map(([s, n]) => (n ? arred(s / n) : 0)), notas: r.notas.sort((a, b) => a[0] - b[0]), // 0 = sem leitura
    })),
  };
}
