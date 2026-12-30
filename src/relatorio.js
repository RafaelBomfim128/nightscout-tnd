// Contas dos relatórios. Funções puras: recebem os blocos e devolvem só os resumos.
import { DIA, diaDe } from './formato.js';

const PASSO = 5 * 60_000; // uma leitura a cada 5 min no máximo, para dois apps não pesarem em dobro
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
  r.quartos.add(Math.floor(ms / (15 * 60_000)));
}

function resumir(r) {
  if (!r.n) return null;
  const media = r.soma / r.n, desvio = Math.sqrt(Math.max(0, r.quad / r.n - media * media)), pct = (k) => arred((100 * r[k]) / r.n, 1);
  return {
    leituras: r.n, media: arred(media), desvio: arred(desvio), variacao: arred((100 * desvio) / media, 1), min: r.min, max: r.max,
    muitoBaixo: pct('muitoBaixo'), baixo: pct('baixo'), alvo: pct('alvo'), alto: pct('alto'), muitoAlto: pct('muitoAlto'), estreita: pct('estreita'),
  };
}

// blocos: [[dia, {d, e}], ...]; fuso: minutos a somar ao horário UTC (Brasília = -180)
export function calcular({ blocos, tratamentos, de, ate, fuso, faixa }) {
  const geral = vazio(), dias = new Map(), horas = Array.from({ length: 24 }, () => []), faixasHora = horas.map(vazio), mapa = Array.from({ length: 7 }, () => horas.map(() => [0, 0])), local = fuso * 60_000;
  let ultimo = -1;
  for (const [dia, b] of [...blocos].sort((x, y) => x[0] - y[0])) {
    for (const l of b.e) {
      const ms = dia * DIA + l[0], v = l[1];
      if (l[4] || ms < de || ms > ate || v < 20 || v > 600) continue; // fora do período, ou código de erro do sensor
      const passo = Math.floor(ms / PASSO);
      if (passo === ultimo) continue;
      ultimo = passo;
      const d = diaDe(ms + local);
      if (!dias.has(d)) dias.set(d, { ...vazio(), carbo: 0, insulina: 0 });
      somar(geral, v, ms, faixa); somar(dias.get(d), v, ms, faixa);
      const quando = new Date(ms + local), h = quando.getUTCHours(), casa = mapa[quando.getUTCDay()][h];
      horas[h].push(v); somar(faixasHora[h], v, ms, faixa);
      casa[0] += v; casa[1]++;
    }
  }
  for (const t of tratamentos) {
    const ms = Date.parse(t.created_at), d = dias.get(diaDe(ms + local));
    if (!d || ms < de || ms > ate) continue;
    if (t.carbs > 0) d.carbo += t.carbs;
    if (t.insulin > 0) d.insulina += t.insulin;
  }
  const total = resumir(geral);
  if (total) {
    total.gmi = arred(3.31 + 0.02392 * (geral.soma / geral.n), 1);
    total.comDados = Math.min(100, arred((100 * geral.quartos.size) / ((ate - de) / (15 * 60_000))));
  }
  return {
    de, ate, faixa, total,
    porHora: horas.map((h) => { if (h.length < 3) return null; h.sort((a, b) => a - b); return [0.1, 0.25, 0.5, 0.75, 0.9].map((p) => arred(percentil(h, p))); }),
    faixasPorHora: faixasHora.map((r) => { const x = r.n >= 3 && resumir(r); return x ? [x.muitoBaixo, x.baixo, x.alvo, x.alto, x.muitoAlto] : null; }),
    mapa: mapa.map((linha) => linha.map(([soma, n]) => (n ? arred(soma / n) : null))), // domingo a sábado, por hora
    dias: [...dias].sort((a, b) => b[0] - a[0]).map(([d, r]) => ({ data: new Date(d * DIA).toISOString().slice(0, 10), ...resumir(r), carbo: arred(r.carbo, 1), insulina: arred(r.insulina, 2) })),
  };
}
