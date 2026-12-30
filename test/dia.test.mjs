import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DIA, MIN, sgv, subir } from './apoio.mjs';

// Um dia pesado: 2 apps por minuto, reenvio de 24 h a cada hora, 10 seguidores, em 4 partes ao mesmo tempo.
test('dia pesado cabe com folga na cota', async () => {
  const ini = Date.now() - DIA;
  const partes = await Promise.all([0, 1, 2, 3].map(async (p) => {
    const s = await subir(), a = await s.cota();
    for (let i = p * 360; i < (p + 1) * 360; i++) {
      const t = ini + i * MIN;
      await s.f('/api/v1/entries', { corpo: [sgv(t, 90 + (i % 100))] });
      await s.f('/api/v1/entries', { corpo: [sgv(t + 20_000, 91 + (i % 100), { device: 'Juggluco' })] });
      await s.f('/api/v1/devicestatus', { corpo: { device: 'xDrip', uploaderBattery: i % 100, created_at: new Date(t).toISOString() } });
      if (i % 60 === 0) await s.f('/api/v1/entries', { corpo: Array.from({ length: i - p * 360 }, (_, k) => sgv(ini + (p * 360 + k) * MIN, 90 + ((p * 360 + k) % 100))) });
      await Promise.all(Array.from({ length: 10 }, (_, k) => s.f(k ? '/api/v1/entries.json?count=10' : '/api/v1/treatments.json')));
    }
    const b = await s.cota(); await s.mf.dispose();
    return Object.fromEntries(Object.keys(b.usado).map((k) => [k, b.usado[k] - a.usado[k]]));
  }));
  const total = Object.fromEntries(Object.keys(partes[0]).map((k) => [k, partes.reduce((x, y) => x + y[k], 0)]));
  console.log('dia pesado:', total);
  assert.ok(total.gravacoes < 15_000 && total.leituras < 1_000_000 && total.pedidos < 30_000);
});
