import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DIA, MIN, sgv, subir } from './apoio.mjs';

test('cota estourada: aviso próprio, e a senha continua sendo conferida', async () => {
  const s = await subir({ SIMULAR_COTA: 'sim' });
  for (const rota of ['/api/nuvem/painel', '/api/v1/entries.json', '/pebble']) {
    const r = await s.f(rota);
    assert.equal(r.status, 503); assert.equal(r.j.error.code, 'storage_quota_exceeded');
    assert.match(r.j.error.message, /Cloudflare/); assert.equal(r.j.error.voltaEm % DIA, 0); assert.ok(r.j.error.voltaEm > Date.now());
  }
  assert.equal((await s.f('/api/v1/verifyauth')).j.message.message, 'OK');
  assert.equal((await s.f('/api/v1/verifyauth', { senha: 'errada' })).j.message.message, 'UNAUTHORIZED');
  assert.equal((await s.f('/api/nuvem/painel', { senha: 'errada' })).status, 401);
  await s.mf.dispose();
});

test('o contador sobrevive quando o servidor dorme, e os dados também', async (t) => {
  const pasta = await mkdtemp(join(tmpdir(), 'nuvem-'));
  let s = await subir({}, pasta);
  t.after(async () => { await s.mf.dispose(); await rm(pasta, { recursive: true, force: true }); });
  await s.f('/api/v1/entries', { corpo: [sgv(Date.now(), 99)] });
  const antes = await s.cota();
  await new Promise((r) => setTimeout(r, 11_000));
  await s.mf.dispose();
  s = await subir({}, pasta);
  const depois = await s.cota();
  assert.equal((await s.f('/api/v1/entries.json')).j[0].sgv, 99);
  assert.deepEqual((await s.f('/api/nuvem/painel')).j.diasAnteriores, []);
  assert.ok(depois.usado.pedidos >= antes.usado.pedidos); assert.ok(depois.usado.gravacoes >= antes.usado.gravacoes);
});
