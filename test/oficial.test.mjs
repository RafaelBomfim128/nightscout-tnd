import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { DIA, HASH, HORA, MIN, sgv, subir } from './apoio.mjs';

let s; before(async () => { s = await subir(); }); after(() => s.mf.dispose());
const agora = Math.floor(Date.now() / MIN) * MIN, iso = (ms) => new Date(ms).toISOString();
const form = (rota, texto, method = 'POST') => s.mf.dispatchFetch('https://ns.test' + rota, { method, headers: { 'api-secret': HASH, 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' }, body: texto }).then((r) => r.json());

test('status: limites e nome só para quem tem a senha', async () => {
  await s.f('/api/nuvem/config', { method: 'PUT', corpo: { nome: 'Ana', baixa: 80, alta: 160 } });
  const sem = (await s.f('/api/v1/status.json', { senha: null })).j, com = (await s.f('/api/v1/status.json?secret=' + HASH, { senha: null })).j;
  assert.equal(sem.settings.customTitle, 'Nightscout'); assert.equal(sem.settings.thresholds.bgTargetTop, 180); assert.equal(sem.runtimeState, 'loaded');
  assert.equal(com.settings.customTitle, 'Ana'); assert.deepEqual(com.settings.thresholds, { bgHigh: 280, bgTargetTop: 160, bgTargetBottom: 80, bgLow: 60 });
  assert.equal(com.settings.language, 'br');
  await s.f('/api/v1/profile/', { method: 'PUT', corpo: { defaultProfile: 'Default', startDate: iso(agora - DIA), store: { Default: { dia: 4 } } } });
  const js = await (await s.mf.dispatchFetch('https://ns.test/api/v1/status.js?secret=' + HASH)).text();
  assert.match(js, /^this\.serverSettings = \{.*"customTitle":"Ana".*\};$/s);
});

test('formulário antigo do careportal: números, horário do evento e pré-bolus', async () => {
  const quando = iso(agora - HORA), l = await form('/api/v1/treatments/', `enteredBy=mae&eventType=Meal+Bolus&glucose=0&carbs=30&insulin=2.5&preBolus=15&notes=almo%C3%A7o&eventTime=${encodeURIComponent(quando)}&boluscalc[foods]=x`);
  assert.equal(l.length, 2); assert.equal(l[0].insulin, 2.5); assert.equal(l[0].carbs, undefined); assert.equal(l[0].created_at, quando); assert.equal(l[0].eventTime, undefined); assert.equal(l[0].boluscalc.foods, 'x');
  assert.equal(l[1].carbs, 30); assert.equal(l[1].created_at, iso(agora - HORA + 15 * MIN)); assert.equal(l[1].notes, 'almoço');
  assert.equal(({}).polluted, undefined); await form('/api/v1/treatments/', 'eventType=Note&notes=x&__proto__[polluted]=1'); assert.equal(({}).polluted, undefined);
});

test('buscas dos relatórios oficiais: texto, tipo e perfis por data', async () => {
  const t = async (q) => (await s.f(`/api/v1/treatments.json?${q}&find[created_at][$gte]=${iso(agora - 2 * DIA)}`)).j.length;
  assert.equal(await t('find[notes]=/ALMOÇO/i'), 2); assert.equal(await t('find[eventType]=/meal/i'), 2); assert.equal(await t('find[notes]=/jantar/i'), 0);
  assert.equal((await s.f('/api/v1/treatments.json?find[notes]=/(/i')).status, 400);
  await s.f('/api/v1/profile/', { method: 'PUT', corpo: { defaultProfile: 'B', startDate: iso(agora - HORA), store: { B: { dia: 3 } } } });
  const antes = (await s.f(`/api/v1/profiles?find[startDate][$lt]=${iso(agora - 2 * HORA)}&sort[startDate]=-1&count=1`)).j;
  assert.equal(antes.length, 1); assert.equal(antes[0].defaultProfile, 'Default');
  assert.equal((await s.f('/api/v1/profile.json?count=20')).j[0].defaultProfile, 'B');
  assert.equal((await s.f('/api/v1/profile/' + antes[0]._id, { method: 'DELETE' })).j.n, 1); assert.equal((await s.f('/api/v1/profile.json')).j.length, 1);
  assert.deepEqual((await s.f('/api/v1/food/regular.json')).j, []);
});

test('carga única da página oficial: 48 h, última troca de sensor e poucas leituras do banco', async () => {
  await s.f('/api/v1/entries', { corpo: Array.from({ length: 3 * 1440 }, (_, i) => sgv(agora - (3 * 1440 - 1 - i) * MIN, 100 + (i % 50))) });
  for (const [t, d] of [['Sensor Change', 9], ['Sensor Change', 20], ['Site Change', 30], ['Note', 12]]) await s.f('/api/v1/treatments', { corpo: { eventType: t, notes: 'n', created_at: iso(agora - d * DIA) } });
  await s.f('/api/v1/devicestatus', { corpo: { device: 'xDrip', uploaderBattery: 70, created_at: iso(agora) } });
  assert.equal((await s.f('/api/nuvem/completo', { senha: null })).status, 401);
  const a = await s.cota(), c = (await s.f('/api/nuvem/completo')).j, b = await s.cota();
  assert.ok(c.sgvs.length >= 2879 && c.sgvs.length <= 2881, String(c.sgvs.length)); assert.ok(c.sgvs[0][0] < c.sgvs.at(-1)[0]); assert.equal(c.sgvs.at(-1)[3], 'xDrip');
  assert.deepEqual(c.treatments.filter((t) => /Change/.test(t.eventType)).map((t) => [t.eventType, Math.round((agora - Date.parse(t.created_at)) / DIA)]), [['Site Change', 30], ['Sensor Change', 9]]);
  assert.deepEqual(c.pode, { read: true, write: true, write_treatment: true });
  assert.equal(c.profiles.length, 1); assert.equal(c.devicestatus.at(-1).uploaderBattery, 70); assert.equal(c.limites.bgTargetBottom, 80);
  const lidas = b.usado.leituras - a.usado.leituras; console.log('abrir a página oficial:', lidas, 'linhas lidas,', JSON.stringify(c).length, 'bytes'); assert.ok(lidas < 100);
});

test('um dia com 5 páginas oficiais abertas não grava nada a mais', async () => {
  const x = await subir(), msgs = [0, 0, 0, 0, 0], ini = Date.now() - 6 * HORA;
  for (let k = 0; k < 5; k++) { await x.f('/api/nuvem/completo'); const r = await x.mf.dispatchFetch('https://ns.test/api/nuvem/ao-vivo', { headers: { upgrade: 'websocket' } }); r.webSocket.accept(); r.webSocket.addEventListener('message', () => msgs[k]++); r.webSocket.send(JSON.stringify({ senha: HASH })); }
  await new Promise((r) => setTimeout(r, 200));
  const a = await x.cota();
  for (let i = 0; i < 360; i++) { await x.f('/api/v1/entries', { corpo: [sgv(ini + i * MIN, 90 + (i % 90))] }); await x.f('/api/v1/devicestatus', { corpo: { device: 'xDrip', uploaderBattery: i % 100, created_at: iso(ini + i * MIN) } }); }
  const b = await x.cota(), w = b.usado.gravacoes - a.usado.gravacoes, p = b.usado.pedidos - a.usado.pedidos;
  await new Promise((r) => setTimeout(r, 300)); await x.mf.dispose();
  console.log(`6 h, 5 páginas oficiais: ${w} gravações, ${p} pedidos, ${msgs[0]} avisos por página`);
  assert.ok(w <= 725 && p <= 725 && msgs.every((m) => m === 721));
});

test('a página oficial montada usa a nossa ligação e não chama Google nem Socket.IO', () => {
  for (const f of ['completo', 'report', 'profile', 'admin', 'food', 'clock/bgclock', 'clock/clock-color', 'clock/clock']) {
    const h = readFileSync(`public/${f}.html`, 'utf8');
    assert.match(h, /src="\/oficial\.js"/); assert.ok(h.slice(0, 1000).includes('<meta charset="utf-8">'), f + ': sem o alfabeto, "ê" vira "Ãª"'); assert.doesNotMatch(h, /socket\.io|googleapis|serviceWorker/);
    for (const [, u] of h.matchAll(/(?:src|href)="([^"#]+\.(?:js|css|png|mp3|ico))"/g)) if (!u.startsWith('/api/')) assert.ok(existsSync('public/' + u.replace(/^\//, '')), `${f}: falta ${u}`);
  }
});

test('tradução: corrige os erros conhecidos e avisa certo antes de apagar', () => {
  const br = JSON.parse(readFileSync('public/translations/pt_BR.json', 'utf8')), texto = JSON.stringify(br);
  assert.equal(br['Silence for %1 minutes'], 'Silenciar por %1 minutos'); assert.match(br['Delete old documents from treatments collection?'], /tratamentos/); assert.doesNotMatch(texto, /Silencir|Suq senha|danco de/);
  for (const k of Object.keys(JSON.parse(readFileSync('scripts/traducao-br.json', 'utf8')))) assert.equal((br[k].match(/%\d/g) ?? []).length, (k.match(/%\d/g) ?? []).length, k);
});
