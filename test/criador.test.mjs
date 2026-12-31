import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { CLIENTE, CONTA, TOKEN, nuvemFalsa } from './nuvem-falsa.mjs';

const B = 'https://criador.test', sha1 = (t) => createHash('sha1').update(t).digest('hex'), abertos = [];
const cod = (await build({ entryPoints: ['criador/src/index.js'], bundle: true, format: 'esm', write: false })).outputFiles[0].text;
async function ligar(nuvem, vars = CLIENTE) {
  let chamadas = 0; const contar = (f) => (p) => { if (++chamadas > 50) throw new Error('Too many subrequests'); return f(p); }; // limite real do plano grátis
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: [{ type: 'ESModule', path: 'i.mjs', contents: cod }], compatibilityDate: '2026-12-01', bindings: vars, outboundService: contar((p) => nuvem.atender(p)), serviceBindings: { ASSETS: contar((p) => { const a = 'criador/public' + new URL(p.url).pathname; return existsSync(a) ? new Response(readFileSync(a)) : new Response('não', { status: 404 }); }) } })); abertos.push(mf);
  const potes = {}, cookie = () => Object.entries(potes).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ');
  const f = async (rota, corpo, cab = {}) => {
    chamadas = 0; const r = await mf.dispatchFetch(B + rota, { method: corpo ? 'POST' : 'GET', redirect: 'manual', headers: { cookie: cookie(), 'x-criador': '1', ...(corpo ? { origin: B } : {}), ...cab }, ...(corpo ? { body: JSON.stringify(corpo) } : {}) });
    for (const c of r.headers.getSetCookie()) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(c); potes[k] = v; assert.match(c, /Secure; HttpOnly; SameSite=Lax/); }
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* sem corpo */ } return { status: r.status, j, ir: r.headers.get('location') };
  };
  const entrar = async () => { const a = new URL((await f('/api/entrar')).ir), q = a.searchParams; assert.equal(q.get('scope'), 'workers-scripts.admin'); assert.equal(q.get('code_challenge_method'), 'S256'); nuvem.codigos.abc = { desafio: q.get('code_challenge'), volta: q.get('redirect_uri') }; return f(`/api/volta?code=abc&state=${q.get('state')}`); };
  const instalar = async (dados, senha) => { const i = await f('/api/instalar/inicio', { conta: CONTA, ...dados }); if (i.status !== 200) return i; let a = i.j.andamento; for (const arquivos of i.j.lotes) { const l = await f('/api/instalar/lote', { andamento: a, arquivos }); if (l.status !== 200) return l; a = l.j.andamento; } const z = await f('/api/instalar/fim', { andamento: a, ...(senha ? { senha: sha1(senha) } : {}) }); return { ...z, inicio: i.j }; };
  return { f, entrar, instalar, potes };
}
// Liga o que foi instalado, com os arquivos que a "Cloudflare" recebeu.
async function usar(s) {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: [{ type: 'ESModule', path: 'p.mjs', contents: s.codigo }], compatibilityDate: s.data, bindings: Object.fromEntries(s.bindings.filter((b) => b.text !== undefined).map((b) => [b.name, b.text])), durableObjects: { NUVEM: { className: 'Nuvem', useSQLite: true } } })); abertos.push(mf);
  return (rota, senha, corpo) => mf.dispatchFetch('https://ns.test' + rota, { method: corpo ? 'POST' : 'GET', headers: { 'api-secret': senha, accept: 'application/json' }, ...(corpo ? { body: JSON.stringify(corpo) } : {}) }).then(async (r) => ({ status: r.status, j: await r.json() }));
}
before(() => assert.ok(existsSync('criador/public/pacote/pacote.json'), 'rode npm run empacotar')); after(() => Promise.all(abertos.map((m) => m.dispose())));

test('conta nova: entra, cria o endereço, instala tudo e o Nightscout funciona', async () => {
  const n = nuvemFalsa(), c = await ligar(n);
  assert.equal((await c.f('/api/contas')).status, 401);
  assert.equal((await c.entrar()).ir, '/?etapa=escolher');
  assert.ok(!Object.values(c.potes).join().includes(TOKEN), 'o cookie não pode mostrar a autorização');
  assert.deepEqual((await c.f('/api/contas')).j, [{ id: CONTA, nome: 'Conta de teste', subdominio: null, programas: [], usados: [] }]);
  const r = await c.instalar({ nome: 'glico-ana' }, 'umasenhaboa123'); assert.equal(r.status, 200, JSON.stringify(r.j));
  assert.match(n.sub, /^tnd-[a-z0-9]{7}$/); assert.equal(r.inicio.endereco, `https://glico-ana.${n.sub}.workers.dev`);
  const s = n.scripts['glico-ana']; assert.ok(s.ligado); assert.equal(s.tag, 'v1'); assert.equal(Object.keys(s.manifest).length, n.arquivos.size + (Object.keys(s.manifest).length - new Set(Object.values(s.manifest).map((x) => x.hash)).size));
  assert.deepEqual(s.config.run_worker_first, ['/api/*', '/pebble']); assert.ok(!JSON.stringify(s.bindings).includes('umasenhaboa123'));
  const pagina = n.arquivos.get(s.manifest['/index.html'].hash); assert.deepEqual(pagina.bytes, readFileSync('public/index.html')); assert.match(pagina.tipo, /^text\/html/); assert.deepEqual(n.arquivos.get(s.manifest['/bundle/js/bundle.app.js'].hash).bytes, readFileSync('public/bundle/js/bundle.app.js'));
  const ns = await usar(s); assert.equal((await ns('/api/v1/verifyauth', sha1('umasenhaboa123'))).j.message.isAdmin, true); assert.equal((await ns('/api/v1/entries.json', 'errada')).status, 401);
  assert.equal((await ns('/api/v1/entries', 'umasenhaboa123', [{ type: 'sgv', sgv: 111, date: Date.now() }])).status, 200); assert.equal((await ns('/api/v1/entries.json', sha1('umasenhaboa123'))).j[0].sgv, 111);
  const p = (await ns('/api/nuvem/painel', 'umasenhaboa123')).j; assert.equal(p.criador, B); assert.equal(p.versao, JSON.parse(readFileSync('package.json')).version, 'a versão do programa e a do pacote precisam ser iguais');
  await c.f('/api/sair', {}); assert.deepEqual(n.revogados, [TOKEN]); assert.equal((await c.f('/api/contas')).status, 401);
});

test('atualizar mantém a senha e os ajustes; trocar a senha muda só ela', async () => {
  const antigos = [{ type: 'durable_object_namespace', name: 'NUVEM', class_name: 'Nuvem' }, { type: 'secret_text', name: 'API_SECRET', text: 'senhaantiga1234' }, { type: 'plain_text', name: 'UNIDADE', text: 'mg/dl' }, { type: 'plain_text', name: 'LEITURA_PUBLICA', text: 'sim' }];
  const n = nuvemFalsa({ sub: 'familia', scripts: { 'meu-ns': { tag: 'v1', bindings: antigos }, velho: { tag: 'v2', bindings: [{ type: 'durable_object_namespace', name: 'ENTRY_STORE' }] }, site: { bindings: [] } } }), c = await ligar(n); await c.entrar();
  assert.deepEqual((await c.f('/api/contas')).j[0].programas, [{ nome: 'meu-ns', nosso: true, versao: null }, { nome: 'velho', nosso: false }]);
  assert.equal((await c.instalar({ nome: 'meu-ns', atualizar: true })).status, 200);
  const v = () => Object.fromEntries(n.scripts['meu-ns'].bindings.map((b) => [b.name, b.text])); assert.equal(v().API_SECRET, 'senhaantiga1234'); assert.equal(v().LEITURA_PUBLICA, 'sim'); assert.ok(v().VERSAO_INSTALADA);
  const antes = n.pedidos.length, r = await c.instalar({ nome: 'meu-ns', atualizar: true }, 'senhanova5678'); assert.equal(r.status, 200, JSON.stringify(r.j)); assert.equal(r.inicio.lotes.length, 0, 'arquivos iguais não são enviados de novo'); assert.ok(n.pedidos.length - antes < 10);
  assert.equal(v().API_SECRET, undefined); assert.equal(v().API_SECRET_HASH, sha1('senhanova5678'));
  const ns = await usar(n.scripts['meu-ns']); assert.equal((await ns('/api/v1/verifyauth', 'senhanova5678')).j.message.isAdmin, true); assert.equal((await ns('/api/v1/verifyauth', 'senhaantiga1234')).j.message.isAdmin, false);
  assert.equal((await c.instalar({ nome: 'velho', atualizar: true })).status, 404); assert.equal((await c.instalar({ nome: 'site' }, 'x')).status, 409); // nunca passa por cima de outro programa
});

test('recusas: sem autorização, estado trocado, outro site, nome ruim, e-mail por confirmar e sem configuração', async () => {
  const n = nuvemFalsa({ emailPendente: true }), c = await ligar(n);
  assert.equal((await c.f('/api/volta?error=access_denied')).ir, '/?erro=recusou'); assert.equal((await c.f('/api/volta?code=abc&state=x')).ir, '/?erro=expirou');
  await c.entrar(); assert.equal((await c.f('/api/sair', {}, { origin: 'https://golpe.test' })).status, 403); assert.equal((await c.f('/api/contas', undefined, { 'x-criador': '' })).status, 403);
  for (const nome of ['ab', 'Maria', 'a--b', '../x', '-ana']) assert.equal((await c.f('/api/instalar/inicio', { conta: CONTA, nome })).j.erro, 'nome');
  assert.equal((await c.f('/api/instalar/inicio', { conta: '../x', nome: 'ana-1' })).j.erro, 'dados');
  assert.equal((await c.f('/api/instalar/inicio', { conta: CONTA, nome: 'ana-1' })).j.erro, 'email');
  assert.equal((await c.f('/api/instalar/fim', { andamento: 'x.y', senha: sha1('a') })).j.erro, 'sessao');
  const s = await ligar(n, {}); assert.equal((await s.f('/api/entrar')).ir, '/?erro=configurar'); assert.equal(Object.keys(n.scripts).length, 0);
});
