import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { calcular, episodios, percentil } from '../src/relatorio.js';
import { tituloDaAba } from '../public/graficos.js';
import { frases } from '../public/resumo.js';
import { DIA, HORA, MIN, sgv, subir } from './apoio.mjs';

const faixa = { baixa: 70, alta: 180 }, meio = 20_000 * DIA; // meia-noite UTC
const bloco = (lista) => [[20_000, { d: ['x'], e: lista }]];

test('contas: média, faixas, variação e hora local', () => {
  const r = calcular({ blocos: bloco([[1 * HORA, 50, 4, 0], [2 * HORA, 100, 4, 0], [3 * HORA, 200, 4, 0], [4 * HORA, 300, 4, 0]]), tratamentos: [{ created_at: new Date(meio + 2 * HORA).toISOString(), carbs: 30, insulin: 2 }], de: meio, ate: meio + DIA, fuso: -180, faixa });
  assert.equal(r.total.media, 163); assert.equal(r.total.muitoBaixo, 25); assert.equal(r.total.alvo, 25); assert.equal(r.total.alto, 25); assert.equal(r.total.muitoAlto, 25);
  assert.equal(r.total.gmi, 7.2);
  assert.equal(r.total.estreita, 25);
  const semana = new Date(meio - DIA).getUTCDay(); // 22h e 23h locais do dia anterior
  assert.equal(r.mapa[semana][22], 50); assert.equal(r.mapa[semana][23], 100); assert.equal(r.mapa[semana][5], null);
  assert.equal(r.dias.length, 2); // 01h e 02h UTC ainda são o dia anterior em Brasília
  assert.equal(r.dias[1].leituras, 2); assert.equal(r.dias[1].carbo, 30); assert.equal(r.dias[1].insulina, 2); assert.equal(r.dias[0].min, 200);
});

test('dois apps no mesmo momento não contam em dobro, e erro do sensor fica de fora', () => {
  const r = calcular({ blocos: bloco([[HORA, 100, 4, 0], [HORA + 20_000, 102, 4, 0], [HORA + 5 * MIN, 9, 4, 0], [HORA + 10 * MIN, 120, 4, 0]]), tratamentos: [], de: meio, ate: meio + DIA, fuso: 0, faixa });
  assert.equal(r.total.leituras, 2); assert.equal(r.total.media, 110);
  assert.equal(calcular({ blocos: [], tratamentos: [], de: meio, ate: meio + DIA, fuso: 0, faixa }).total, null);
  assert.equal(percentil([10, 20, 30, 40], 0.5), 25);
});

let s; before(async () => { s = await subir(); }); after(() => s.mf.dispose());
test('ajustes valem no relatório, e limites errados são recusados', async () => {
  assert.equal((await s.f('/api/nuvem/config', { method: 'PUT', corpo: { nome: 'Ana', baixa: 10, alta: 180 } })).status, 400);
  assert.equal((await s.f('/api/nuvem/config', { senha: null, method: 'PUT', corpo: { nome: 'x', baixa: 70, alta: 180 } })).status, 401);
  await s.f('/api/nuvem/config', { method: 'PUT', corpo: { nome: ' Ana ', baixa: 80, alta: 140 } });
  await s.f('/api/v1/entries', { corpo: [sgv(Date.now() - HORA, 150), sgv(Date.now() - 2 * HORA, 100)] });
  const r = (await s.f('/api/nuvem/relatorio?dias=7&fuso=-180')).j;
  assert.equal(r.total.alvo, 50); assert.equal(r.total.alto, 50); assert.equal(r.periodo, 7);
  assert.equal((await s.f('/api/nuvem/painel')).j.config.nome, 'Ana');
});

test('episódios: 15 min ou mais, junta voltas curtas e para quando faltam leituras', () => {
  const ver = (valores, extra = []) => { const e = episodios((v) => v < 70); valores.forEach((v, i) => e.ver(meio + i * 5 * MIN, v)); for (const [m, v] of extra) e.ver(meio + m * MIN, v); return e.resumo(-3 * HORA); };
  assert.equal(ver([100, 60, 60, 100, 100, 100]).n, 0); // 10 min não conta
  assert.deepEqual(ver([100, 60, 60, 60, 100, 100, 100]), { n: 1, media: 15, maior: 15, partes: [0, 0, 0, 1] }); // 21h em Brasília: noite
  assert.deepEqual(ver([60, 60, 60, 90, 90, 60, 60, 90, 90, 90]).maior, 35); // voltou só 10 min: é o mesmo
  assert.equal(ver([60, 60, 60, 90, 90, 90, 60, 60, 60]).n, 2);
  assert.deepEqual(ver([60, 60, 60], [[120, 60], [125, 60], [130, 60]]), { n: 2, media: 15, maior: 15, partes: [0, 0, 0, 2] }); // buraco nas leituras não vira uma baixa de 2 horas
});

test('datas escolhidas, período anterior e curva de cada dia', async () => {
  const t = await subir(), hoje = Math.floor((Date.now() - 3 * HORA) / DIA), ini = (hoje - 3) * DIA + 3 * HORA, data = (d) => new Date(d * DIA).toISOString().slice(0, 10); // meia-noite de Brasília, 3 dias atrás
  const encher = (d, v) => t.f('/api/v1/entries', { corpo: Array.from({ length: 288 }, (_, i) => sgv(ini + d * DIA + i * 5 * MIN, v)) });
  await encher(-1, 200); await encher(0, 100); await encher(1, 60);
  await t.f('/api/v1/treatments', { corpo: { eventType: 'Meal Bolus', carbs: 30, insulin: 2, created_at: new Date(ini + 12 * HORA).toISOString() } });
  const r = (await t.f(`/api/nuvem/relatorio?de=${data(hoje - 3)}&ate=${data(hoje - 3)}&fuso=-180`)).j;
  assert.equal(r.periodo, 1); assert.equal(r.dias.length, 1); assert.equal(r.total.alvo, 100); assert.equal(r.total.leituras, 288); assert.equal(r.total.comDados, 100);
  assert.equal(r.anterior.media, 200); assert.equal(r.anterior.alto, 100);
  assert.equal(r.dias[0].linha.length, 288); assert.ok(r.dias[0].linha.every((v) => v === 100)); assert.deepEqual(r.dias[0].notas, [[720, 30, 2]]);
  assert.deepEqual(r.curva[24], [100, 100, 100, 100, 100]); assert.equal(r.episodios.baixas.n, 0);
  const b = (await t.f(`/api/nuvem/relatorio?de=${data(hoje - 2)}&ate=${data(hoje - 2)}&fuso=-180`)).j; assert.deepEqual(b.episodios.baixas, { n: 1, media: 1440, maior: 1440, partes: [1, 0, 0, 0] });
  for (const q of ['de=2026-02-10&ate=2026-02-01', 'de=2026-01-01&ate=2026-12-01', 'de=x&ate=2026-01-01', 'de=2026-01-01', `de=${data(hoje + 3)}&ate=${data(hoje + 4)}`]) assert.equal((await t.f('/api/nuvem/relatorio?fuso=-180&' + q)).status, 400, q);
  await t.mf.dispose();
});

test('90 dias de 1 em 1 minuto, comparados com os 90 anteriores: rápido, sem gravar e com poucas leituras do banco', async () => {
  const ini = Date.now() - 179 * DIA, dia = (d, passo) => s.f('/api/v1/entries', { corpo: Array.from({ length: 1440 / passo }, (_, i) => ({ type: 'sgv', sgv: 80 + ((i * passo + d) % 120), date: ini + d * DIA + i * passo * MIN, direction: 'Flat', device: 'x' })) });
  for (let d = 0; d < 179; d++) { await dia(d, d < 89 ? 5 : 1); await s.f('/api/v1/treatments', { corpo: { eventType: 'Meal Bolus', carbs: 40, insulin: 3, created_at: new Date(ini + d * DIA).toISOString() } }); }
  const a = (await s.cota()).usado, t = Date.now(), r = (await s.f('/api/nuvem/relatorio?dias=90&fuso=-180')).j, ms = Date.now() - t, b = (await s.cota()).usado, lidas = b.leituras - a.leituras;
  console.log(`90 dias: ${ms} ms, ${lidas} linhas lidas, ${b.gravacoes - a.gravacoes} gravadas, ${r.total.leituras} leituras no cálculo, ${Math.round(JSON.stringify(r).length / 1024)} KB`);
  const sete = (await s.f('/api/nuvem/relatorio?dias=7&fuso=-180')).j;
  assert.equal(sete.dias.length, 7); assert.equal((sete.de - 180 * MIN) % DIA, 0); assert.equal(sete.anterior.comDados, 100);
  assert.ok(r.dias.length >= 89 && r.anterior.comDados >= 98 && lidas < 400 && ms < 3000); assert.ok(b.gravacoes - a.gravacoes <= 1); // só o próprio contador
});

test('frases: descrevem sem julgar, e só comparam quando há dados', () => {
  const total = { alvo: 87.5, alto: 11, muitoAlto: 0.1, baixo: 0.9, muitoBaixo: 0.5, comDados: 98 }, horas = Array.from({ length: 24 }, (_, h) => [0, 0, h === 13 || h === 14 ? 50 : 95, h === 13 || h === 14 ? 50 : 5, 0]);
  const r = { periodo: 14, total, anterior: { alvo: 80, comDados: 90 }, episodios: { baixas: { n: 5, partes: [4, 0, 1, 0] } }, faixasPorHora: horas, dias: [1, 2, 3] };
  assert.deepEqual(frases(r), ['Em média, por dia: 21 h na faixa, 2 h 40 min acima e 20 min abaixo.', 'O tempo na faixa foi de 88%. Nos 14 dias anteriores, foi de 80%.', 'Houve 5 baixas de 15 minutos ou mais. 4 começaram de madrugada (0h às 6h).', 'O horário com mais tempo acima da faixa foi entre 12h e 15h.']);
  const p = frases({ ...r, anterior: null, total: { ...total, comDados: 40, alto: 0, muitoAlto: 0 }, episodios: { baixas: { n: 0, partes: [0, 0, 0, 0] } } });
  assert.match(p[0], /leituras em 40%/); assert.equal(p[1], 'Em média, por dia: 21 h na faixa, 20 min abaixo.'); assert.equal(p[2], 'Nenhuma baixa de 15 minutos ou mais.'); assert.equal(p.length, 3);
  assert.equal(frases({ ...r, episodios: { baixas: { n: 1, partes: [0, 0, 1, 0] } } })[2], 'Houve 1 baixa de 15 minutos ou mais, à tarde (12h às 18h).');
});

test('título da aba: valor, mudança e seta da tendência', () => {
  assert.equal(tituloDaAba(187, 7, 'FortyFiveUp'), '187 +7 ↗\uFE0E');
  assert.equal(tituloDaAba(90, 0, 'Flat'), '90 +0 →\uFE0E');
  assert.equal(tituloDaAba(64, -12, 'DoubleDown'), '64 -12 ⇊\uFE0E');
  assert.equal(tituloDaAba(110, null, 'NOT COMPUTABLE'), '110'); // sem mudança nem seta: só o valor
});
