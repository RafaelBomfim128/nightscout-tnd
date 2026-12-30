import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { calcular, percentil } from '../src/relatorio.js';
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

test('90 dias de 1 em 1 minuto: relatório rápido e com poucas leituras do banco', async () => {
  const ini = Date.now() - 89 * DIA;
  for (let d = 0; d < 89; d++) await s.f('/api/v1/entries', { corpo: Array.from({ length: 1440 }, (_, i) => ({ type: 'sgv', sgv: 80 + ((i + d) % 120), date: ini + d * DIA + i * MIN, direction: 'Flat', device: 'x' })) });
  const a = (await s.cota()).usado.leituras, t = Date.now(), r = (await s.f('/api/nuvem/relatorio?dias=90&fuso=-180')).j, ms = Date.now() - t, lidas = (await s.cota()).usado.leituras - a;
  console.log(`90 dias: ${ms} ms, ${lidas} linhas lidas, ${r.total.leituras} leituras no cálculo`);
  const seis = (await s.f('/api/nuvem/relatorio?dias=7&fuso=-180')).j;
  assert.equal(seis.dias.length, 7); assert.equal((seis.de - 180 * MIN) % DIA, 0);
  assert.ok(r.dias.length >= 89 && lidas < 250 && ms < 3000);
});
