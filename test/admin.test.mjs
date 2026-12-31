import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, test } from 'node:test';
import { DIA, HASH, HORA, MIN, sgv, subir } from './apoio.mjs';

let s; before(async () => { s = await subir(); }); after(() => s.mf.dispose());
const agora = Math.floor(Date.now() / MIN) * MIN, iso = (ms) => new Date(ms).toISOString(), sha1 = (x) => createHash('sha1').update(x).digest('hex');
const form = (rota, texto, method = 'POST') => s.mf.dispatchFetch('https://ns.test' + rota, { method, headers: { 'api-secret': HASH, 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' }, body: texto }).then(async (r) => ({ status: r.status, j: await r.json() }));
const com = (token, rota, extra = {}) => s.f(rota + (rota.includes('?') ? '&' : '?') + 'token=' + token, { senha: null, ...extra });
const vivo = async (msg) => { const r = await s.mf.dispatchFetch('https://ns.test/api/nuvem/ao-vivo', { headers: { upgrade: 'websocket' } }), ws = r.webSocket; ws.accept(); const v = { msgs: [], fechou: null }; ws.addEventListener('message', (e) => v.msgs.push(JSON.parse(e.data).tipo)); ws.addEventListener('close', (e) => { v.fechou = e.code; }); ws.send(JSON.stringify(msg)); await new Promise((x) => setTimeout(x, 150)); return v; };

test('variáveis: padrão igual ao recomendado, e os mesmos nomes do Fly.io valem aqui', async () => {
  const p = (await s.f('/api/v1/status.json')).j;
  assert.deepEqual(p.settings.thresholds, { bgHigh: 280, bgTargetTop: 180, bgTargetBottom: 70, bgLow: 60 });
  for (const x of ['careportal', 'basal', 'dbsize', 'rawbg', 'iob', 'cob', 'bwp', 'cage', 'iage', 'sage', 'boluscalc', 'loop', 'pump', 'profile', 'food', 'openaps', 'bage', 'override', 'speech', 'simplealarms']) assert.ok(p.settings.enable.includes(x), x);
  assert.equal(p.settings.showPlugins, 'careportal dbsize delta direction upbat'); assert.equal(p.settings.authDefaultRoles, 'denied'); assert.equal(p.settings.timeFormat, 24); assert.equal(p.settings.alarmTimeagoUrgentMins, '30'); assert.equal(p.settings.theme, 'colors');
  assert.deepEqual(p.extendedSettings.bolus, { renderOver: 1 }); assert.equal(p.boluscalcEnabled, true); assert.equal(p.version, '15.0.9');
  const x = await subir({ BG_HIGH: '300', BG_LOW: '55', BG_TARGET_TOP: '170', CUSTOM_TITLE: 'Casa', ENABLE: 'careportal iob pushover', SHOW_PLUGINS: 'iob', AUTH_DEFAULT_ROLES: 'readable', ALARM_LOW: 'off', DISPLAY_UNITS: 'mmol/L', BRIDGE_PASSWORD: 'nao-pode-sair', PUSHOVER_API_TOKEN: 'nem-este', MONGODB_URI: 'nem-isto' });
  const v = (await x.f('/api/v1/status.json')).j, t = JSON.stringify(v);
  assert.deepEqual(v.settings.thresholds, { bgHigh: 300, bgTargetTop: 170, bgTargetBottom: 70, bgLow: 55 }); assert.equal(v.settings.customTitle, 'Casa'); assert.equal(v.settings.alarmLow, false); assert.equal(v.settings.units, 'mmol'); assert.ok(!v.settings.enable.includes('cob'));
  assert.doesNotMatch(t, /nao-pode-sair|nem-este|nem-isto/);
  assert.equal((await x.f('/api/nuvem/painel')).j.config.alta, 170); // a nossa página segue a mesma variável
  await x.f('/api/v1/entries', { corpo: [sgv(agora, 101)] });
  assert.equal((await x.f('/api/v1/entries.json', { senha: null })).j[0].sgv, 101); assert.equal((await x.f('/api/v1/entries', { senha: null, corpo: [sgv(agora, 1)] })).status, 401); // readable: vê, mas não grava
  assert.equal((await x.f('/api/v1/entries.json', { senha: 'errada' })).status, 401); await x.mf.dispose();
});

test('token de leitura: cria pela página Admin, vê tudo, não altera nada e para de valer ao apagar', async () => {
  await s.f('/api/v1/entries', { corpo: [sgv(agora, 123)] });
  const criado = await form('/api/v2/authorization/subjects/', 'name=Av%C3%B3+Maria&roles%5B%5D=readable&notes=celular'); assert.equal(criado.status, 200); assert.deepEqual(criado.j.roles, ['readable']);
  const [p] = (await s.f('/api/v2/authorization/subjects')).j; assert.equal(p.accessToken, 'avmaria-' + sha1(HASH + p._id).slice(0, 16)); // mesma conta do Nightscout
  const t = p.accessToken;
  assert.equal((await com(t, '/api/v1/entries.json')).j[0].sgv, 123);
  assert.equal((await s.f('/api/v1/entries.json', { senha: sha1(t) })).j[0].sgv, 123); // jeito do xDrip: token no lugar da senha
  for (const [rota, method, corpo] of [['/api/v1/entries', 'POST', [sgv(agora + MIN, 99)]], ['/api/v1/treatments', 'POST', { eventType: 'Note', notes: 'x' }], ['/api/v1/entries/*?find[date][$gte]=0', 'DELETE'], ['/api/nuvem/config', 'PUT', { nome: 'x', baixa: 70, alta: 180 }], ['/api/v2/authorization/subjects', 'GET'], ['/api/v2/authorization/roles', 'GET']]) assert.equal((await com(t, rota, { method, corpo })).status, 401, rota);
  const v = (await com(t, '/api/v1/verifyauth')).j.message; assert.deepEqual([v.canRead, v.canWrite, v.isAdmin, v.rolefound], [true, false, false, 'FOUND']);
  // A página oficial troca o token por uma ficha temporária
  const st = (await com(t, '/api/v1/status.json')).j; assert.equal(st.authorized.sub, 'Avó Maria'); assert.deepEqual(st.authorized.permissionGroups, [['*:*:read'], []]); assert.ok(st.authorized.exp - st.authorized.iat === 8 * 3600);
  const j = (await s.f('/api/v2/authorization/request/' + t, { senha: null })).j; assert.equal(j.sub, 'Avó Maria');
  const bearer = (tk) => s.f('/api/nuvem/completo', { senha: null, headers: { authorization: 'Bearer ' + tk } }), c = await bearer(j.token); assert.deepEqual(c.j.pode, { read: true, write: false, write_treatment: false });
  assert.equal((await bearer(j.token.slice(0, -4) + 'AAAA')).status, 401); // assinatura mexida
  const pagina = (await com(t, '/api/nuvem/painel')).j; assert.deepEqual(pagina.pode, { anotar: false, apagar: false, ajustar: false });
  const w = await vivo({ senha: t }), errado = await vivo({ senha: 'abc-0000000000000000' }), ninguem = await vivo({}); assert.deepEqual(w.msgs, ['conectado']); assert.equal(errado.fechou, 4001); assert.equal(ninguem.fechou, 4001);
  await s.f('/api/v2/authorization/subjects/' + p._id, { method: 'DELETE' }); await new Promise((x) => setTimeout(x, 150));
  assert.equal(w.fechou, 4001, 'a página aberta com o token apagado precisa parar'); assert.equal((await com(t, '/api/v1/entries.json')).status, 401); assert.equal((await bearer(j.token)).status, 401); assert.equal((await s.f('/api/v2/authorization/request/' + t, { senha: null })).status, 401);
});

test('papéis: os prontos aparecem, um novo vale na hora, e nome é obrigatório', async () => {
  assert.deepEqual((await s.f('/api/v2/authorization/roles')).j.map((r) => r.name), ['activity', 'admin', 'careportal', 'denied', 'devicestatus-upload', 'readable', 'status-only']);
  const r = (await form('/api/v2/authorization/roles/', 'name=escola&permissions%5B%5D=api:entries:read&permissions%5B%5D=api:treatments:create')).j; assert.deepEqual(r.permissions, ['api:entries:read', 'api:treatments:create']);
  const e = (await form('/api/v2/authorization/subjects/', 'name=Escola&roles%5B%5D=escola')).j, t = (await s.f('/api/v2/authorization/subjects')).j.find((x) => x._id === e._id).accessToken;
  assert.equal((await com(t, '/api/v1/entries.json')).status, 200); assert.equal((await com(t, '/api/v1/treatments.json')).status, 401); assert.equal((await com(t, '/api/v1/treatments', { corpo: { eventType: 'Note', notes: 'lanche' } })).status, 200);
  await form('/api/v2/authorization/subjects/', `_id=${e._id}&name=Escola&roles%5B%5D=denied`, 'PUT'); assert.equal((await com(t, '/api/v1/entries.json')).status, 401);
  assert.equal((await form('/api/v2/authorization/subjects/', 'name=+')).status, 400); assert.equal((await form('/api/v2/authorization/subjects/', 'name=x', 'PUT')).status, 400);
  assert.ok((await s.f('/api/v2/authorization/permissions')).j.includes('api:entries:read')); assert.equal((await s.f('/api/v2/authorization/subjects', { senha: null })).status, 401);
});

test('limpeza: só apaga o período pedido, diz quantos foram e gasta pouco', async () => {
  const x = await subir(), n = async (q) => (await x.f('/api/v1/entries.json?count=100000&' + q)).j.length;
  for (let d = 0; d < 20; d++) { await x.f('/api/v1/entries', { corpo: Array.from({ length: 288 }, (_, i) => sgv(agora - d * DIA - i * 5 * MIN, 100)) }); await x.f('/api/v1/treatments', { corpo: { eventType: 'Note', notes: 'n' + d, created_at: iso(agora - d * DIA) } }); }
  await x.f('/api/v1/devicestatus', { corpo: { device: 'xDrip', uploaderBattery: 70 } });
  const total = await n('find[date][$gte]=0'); assert.equal(total, 5760);
  assert.equal((await x.f('/api/v1/entries/', { method: 'DELETE' })).status, 400); assert.equal((await x.f('/api/v1/treatments/*', { method: 'DELETE' })).status, 400); assert.equal(await n('find[date][$gte]=0'), total, 'sem período, não apaga nada');
  const corte = agora - 10 * DIA, a = await x.cota(), r = (await x.f(`/api/v1/entries/?find[date][$lte]=${corte}`, { method: 'DELETE' })).j, b = await x.cota();
  assert.equal(r.n, 2880); assert.equal(r.deletedCount, 2880); assert.equal(await n('find[date][$gte]=0'), 2880); assert.ok(b.usado.gravacoes - a.usado.gravacoes <= 14, String(b.usado.gravacoes - a.usado.gravacoes));
  const meio = `find[date][$gte]=${agora - 3 * DIA}&find[date][$lte]=${agora - 2 * DIA}`; assert.equal((await x.f('/api/v1/entries/*?' + meio + '&count=100000', { method: 'DELETE' })).j.n, 289); assert.equal(await n(meio), 0); assert.equal(await n('find[date][$gte]=0'), 2880 - 289);
  const [g] = (await x.f('/api/v1/entries.json?count=1')).j; assert.equal((await x.f('/api/v1/entries/' + g._id, { method: 'DELETE' })).j.n, 1); assert.notEqual((await x.f('/api/v1/entries.json?count=1')).j[0]._id, g._id);
  assert.equal((await x.f('/api/v1/treatments/?find[created_at][$lte]=' + iso(agora - 15 * DIA), { method: 'DELETE' })).j.n, 5);
  assert.equal((await x.f('/api/v1/devicestatus/*', { method: 'DELETE' })).j.n, 1); assert.deepEqual((await x.f('/api/v1/devicestatus.json')).j, []);
  await x.f('/api/v1/treatments', { corpo: { eventType: 'Note', notes: 'data errada', created_at: '2031-05-05T10:00:00.000Z' } }); assert.equal((await x.f('/api/v1/treatments.json?&find[created_at][$gte]=' + iso(agora + HORA))).j[0].notes, 'data errada');
  for (let i = 0; i < 14; i++) await x.f('/api/v1/profile/', { method: 'PUT', corpo: { defaultProfile: 'P' + i, startDate: iso(agora - i * DIA), store: { a: {} } } });
  assert.equal((await x.f('/api/v1/profile/?keep=10', { method: 'DELETE' })).j.n, 4); assert.equal((await x.f('/api/v1/profile.json?count=1')).j[0].defaultProfile, 'P0'); assert.equal((await x.f('/api/v1/profile/', { method: 'DELETE' })).status, 400);
  await x.mf.dispose();
});

test('alimentos: o editor da página oficial salva, lista e apaga', async () => {
  const f = (await form('/api/v1/food/', 'type=food&name=Arroz&portion=100&carbs=28&unit=g')).j[0]; assert.match(f._id, /^[0-9a-f]{24}$/);
  await form('/api/v1/food/', `type=quickpick&name=Almo%C3%A7o&hidden=false&position=2&foods%5B0%5D%5Bname%5D=Arroz&foods%5B0%5D%5Bcarbs%5D=28&foods%5B1%5D%5Bname%5D=Feij%C3%A3o`); await form('/api/v1/food/', 'type=quickpick&name=Oculto&hidden=true&position=1');
  const q = (await s.f('/api/v1/food/quickpicks.json')).j; assert.equal(q.length, 1); assert.deepEqual(q[0].foods, [{ name: 'Arroz', carbs: '28' }, { name: 'Feijão' }]);
  await form('/api/v1/food/', `_id=${f._id}&type=food&name=Arroz+integral&carbs=25`, 'PUT'); assert.deepEqual((await s.f('/api/v1/food/regular.json')).j.map((x) => x.name), ['Arroz integral']);
  await s.f('/api/v1/food/' + f._id, { method: 'DELETE' }); assert.equal((await s.f('/api/v1/food.json')).j.length, 2);
});
