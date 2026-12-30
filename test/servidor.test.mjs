import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { DIA, HASH, HORA, MIN, SENHA, sgv, subir } from './apoio.mjs';

let s; before(async () => { s = await subir(); }); after(() => s.mf.dispose());
const agora = Math.floor(Date.now() / MIN) * MIN;

test('sem senha não lê nem grava; senha aceita em SHA-1 (maiúsculo ou não), texto ou no endereço', async () => {
  assert.equal((await s.f('/api/v1/entries.json', { senha: null })).status, 401);
  assert.equal((await s.f('/api/v1/entries', { senha: null, corpo: [sgv(agora)] })).status, 401);
  assert.equal((await s.f('/api/v1/entries.json', { senha: 'errada' })).status, 401);
  for (const senha of [HASH, HASH.toUpperCase(), SENHA]) assert.equal((await s.f('/api/v1/entries.json', { senha })).status, 200);
  assert.equal((await s.f('/api/v1/entries.json?secret=' + HASH, { senha: null })).status, 200);
  assert.equal((await s.f('/api/v1/verifyauth', { senha: 'errada' })).j.message.message, 'UNAUTHORIZED');
  assert.equal((await s.f('/api/v1/verifyauth')).j.message.canWrite, true);
  assert.equal((await s.f('/api/v1/status.json', { senha: null })).j.status, 'ok');
});

test('endereço do xDrip aberto no navegador leva para a página', async () => {
  const r = await s.mf.dispatchFetch('https://ns.test/api/v1/', { redirect: 'manual' });
  assert.equal(r.status, 302); assert.equal(r.headers.get('location'), 'https://ns.test/');
});

test('glicemia: grava, lê, não repete, corrige e aceita atrasadas sem perder o resto do dia', async () => {
  const env = await s.f('/api/v1/entries', { corpo: [sgv(agora - 5 * MIN, 100), sgv(agora, 110)] });
  assert.equal(env.j.length, 2);
  let l = (await s.f('/api/v1/entries.json?count=10')).j;
  assert.deepEqual(l.map((e) => e.sgv), [110, 100]);
  assert.equal(l[0].date, agora); assert.equal(l[0].direction, 'Flat'); assert.match(l[0]._id, /^[0-9a-f]{24}$/);
  await s.f('/api/v1/entries', { corpo: [sgv(agora, 110)] });
  await s.f('/api/v1/entries', { corpo: [sgv(agora, 115)] });
  l = (await s.f('/api/v1/entries.json?count=10')).j;
  assert.deepEqual(l.map((e) => e.sgv), [115, 100]);
  const velho = agora - 40 * DIA;
  await s.f('/api/v1/entries', { corpo: [sgv(velho, 80)] });
  await s.f('/api/v1/entries', { corpo: [sgv(velho + MIN, 81)] });
  l = (await s.f(`/api/v1/entries.json?count=99&find[date][$gte]=${velho - HORA}&find[date][$lte]=${velho + HORA}`)).j;
  assert.deepEqual(l.map((e) => e.sgv), [81, 80]);
  assert.deepEqual((await s.f(`/api/v1/entries.json?count=99&find[date][$gte]=${velho - HORA}`)).j.map((e) => e.sgv), [115, 100, 81, 80]);
  assert.deepEqual((await s.f(`/api/v1/entries.json?count=99&find[dateString][$lt]=${new Date(velho + HORA).toISOString()}`)).j.map((e) => e.sgv), [81, 80]);
  assert.equal((await s.f('/api/v1/entries/current.json')).j[0].sgv, 115);
  const texto = (await s.f('/api/v1/entries/sgv?count=1', { headers: { accept: '*/*' } })).j;
  assert.equal(texto.split('\t')[2], '115');
});

test('entrada ruim dá erro claro e não grava nada do lote', async () => {
  const antes = (await s.f('/api/v1/entries.json?count=99')).j.length;
  assert.equal((await s.f('/api/v1/entries', { corpo: [sgv(agora - 9 * MIN), { type: 'sgv', date: agora }] })).status, 400);
  assert.equal((await s.f('/api/v1/entries', { corpo: [sgv(agora + 3 * DIA)] })).status, 400);
  assert.equal((await s.f('/api/v1/entries.json?find[sgv][$regex]=1')).status, 400);
  assert.equal((await s.f('/api/v1/entries.json?count=99')).j.length, antes);
});

test('tratamentos: cria, edita, muda de dia, apaga e não duplica', async () => {
  const c = new Date(agora - HORA).toISOString();
  const [t] = (await s.f('/api/v1/treatments', { corpo: { eventType: 'Meal Bolus', carbs: '30', insulin: 2.5, created_at: c } })).j;
  assert.equal(t.carbs, 30);
  await s.f('/api/v1/treatments', { corpo: { eventType: 'Meal Bolus', carbs: '30', insulin: 2.5, created_at: c } });
  assert.equal((await s.f('/api/v1/treatments.json')).j.length, 1);
  await s.f('/api/v1/treatments', { method: 'PUT', corpo: { ...t, carbs: 40, created_at: new Date(agora - 30 * DIA).toISOString() } });
  assert.equal((await s.f('/api/v1/treatments.json')).j.length, 0);
  const [m] = (await s.f(`/api/v1/treatments.json?find[created_at][$gte]=${new Date(agora - 31 * DIA).toISOString()}`)).j;
  assert.equal(m.carbs, 40); assert.equal(m._id, t._id);
  assert.equal((await s.f('/api/v1/treatments/' + t._id, { method: 'DELETE' })).j.n, 1);
  assert.equal((await s.f('/api/v1/treatments/' + t._id)).j.length, 0);
});

test('status, perfil, pebble e propriedades usados por relógios e painéis', async () => {
  await s.f('/api/v1/devicestatus', { corpo: { device: 'xDrip', uploaderBattery: 77 } });
  assert.equal((await s.f('/api/v1/devicestatus.json?count=1')).j[0].uploaderBattery, 77);
  await s.f('/api/v1/profile', { corpo: { defaultProfile: 'Default', store: { Default: { dia: 4 } } } });
  assert.equal((await s.f('/api/v1/profile.json')).j[0].store.Default.dia, 4);
  const p = (await s.f('/pebble')).j; assert.equal(p.bgs[0].sgv, '115'); assert.equal(p.bgs[0].bgdelta, 15); assert.equal(p.bgs[0].battery, '77');
  const v = (await s.f('/api/v2/properties/bgnow,delta,dbsize')).j; assert.equal(v.delta.display, '+15'); assert.ok('totalDataSize' in v.dbsize);
  assert.equal((await s.f('/api/v3/version')).status, 404);
  assert.equal((await s.f('/api/v1/entries.json', { method: 'OPTIONS', senha: null })).h.get('access-control-allow-origin'), '*');
});

test('página ao vivo recebe a glicemia, mas só depois de mandar a senha', async () => {
  const abrir = async () => { const r = await s.mf.dispatchFetch('https://ns.test/api/nuvem/ao-vivo', { headers: { upgrade: 'websocket' } }); const msgs = [], fim = []; r.webSocket.accept(); r.webSocket.addEventListener('message', (e) => msgs.push(JSON.parse(e.data))); r.webSocket.addEventListener('close', (e) => fim.push(e.code)); return { ws: r.webSocket, msgs, fim }; };
  const boa = await abrir(), muda = await abrir(), ruim = await abrir();
  boa.ws.send(JSON.stringify({ senha: HASH })); ruim.ws.send(JSON.stringify({ senha: 'x' }));
  await new Promise((r) => setTimeout(r, 200));
  await s.f('/api/v1/entries', { corpo: [sgv(agora + MIN, 130)] });
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(boa.msgs.map((m) => m.tipo), ['conectado', 'glicemias']); assert.equal(boa.msgs[1].itens[0][1], 130);
  assert.equal(muda.msgs.length, 0); assert.deepEqual(ruim.fim, [4001]);
});
