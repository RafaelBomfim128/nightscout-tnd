import { PERMISSOES, TUDO, arvore, assinar, identificar, permissoesFixas, pode } from './acesso.js';
import { ErroPedido, hashDaSenha, lerFiltros, textoEntradas } from './formato.js';
import { NIGHTSCOUT } from './nightscout/versao.js';
import { papeisPadrao, status } from './oficial.js';
export { Nuvem } from './nuvem.js';

const VERSAO = '0.7.1';
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, accept, api-secret, authorization, if-modified-since',
  'access-control-max-age': '86400',
};
const json = (dados, status = 200, extra = {}) => new Response(JSON.stringify(dados), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS, ...extra },
});

let naoContados = 0; // pedidos respondidos sem acordar o banco, somados no próximo que acordar

export const ehErroDeCota = (e) => /exceeded allowed|free tier|exceeded.{0,40}(daily|limit|quota)|daily.{0,30}(limit|quota)/i.test(String(e?.message ?? e));

function respostaCota() {
  const agora = Date.now(), volta = (Math.floor(agora / 86_400_000) + 1) * 86_400_000;
  return json({
    error: {
      code: 'storage_quota_exceeded', // mesmo código que o "Testar meu Nightscout" do site já conhece
      message: 'O limite gratuito diário da Cloudflare acabou. O Nightscout volta sozinho às 21h (horário de Brasília). A senha não é o problema.',
      voltaEm: volta,
    },
  }, 503, { 'retry-after': String(Math.ceil((volta - agora) / 1000)) });
}

// Formulário antigo da página oficial: a=1&b[c]=2&d[]=3&e[0][f]=4
function lerFormulario(texto) {
  const o = {};
  for (const [k, v] of new URLSearchParams(texto)) {
    const partes = [k.split('[')[0], ...[...k.matchAll(/\[([^\]]*)\]/g)].map((x) => x[1])]; let alvo = o;
    if (!partes[0] || partes.some((p) => p === '__proto__' || p === 'constructor' || p === 'prototype')) continue;
    partes.forEach((p, i) => {
      const nome = Array.isArray(alvo) && (p === '' || !/^\d+$/.test(p)) ? alvo.length : p;
      if (i === partes.length - 1) { alvo[nome] = v; return; }
      const lista = partes[i + 1] === '' || partes[i + 1] === '0';
      alvo = alvo[nome] && typeof alvo[nome] === 'object' ? alvo[nome] : (alvo[nome] = lista ? [] : {});
    });
  }
  return o;
}

async function lerCorpo(pedido) {
  const texto = await pedido.text();
  if (texto.length > 2_000_000) throw new ErroPedido(413, 'Envio grande demais. Mande em partes menores.');
  // A página oficial manda alguns formulários no formato antigo: a=1&b[c]=2
  if (/x-www-form-urlencoded/.test(pedido.headers.get('content-type') ?? '') && !/^\s*[[{]/.test(texto)) return lerFormulario(texto);
  try { return JSON.parse(texto); } catch { throw new ErroPedido(400, 'O envio não está em JSON.'); }
}

async function rotear(pedido, env, url) {
  const metodo = pedido.method === 'HEAD' ? 'GET' : pedido.method;
  if (metodo === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  let rota = url.pathname.replace(/\/{2,}/g, '/').replace(/\/$/, '');
  const querJson = /\.json$/.test(rota) || /json/.test(pedido.headers.get('accept') ?? '');
  rota = rota.replace(/\.json$/, '');

  // Quem abre o endereço do xDrip no navegador vai para a página.
  if (/^\/api(\/v1)?$/.test(rota) && metodo === 'GET') return Response.redirect(url.origin + '/', 302);

  // ---------- Quem está pedindo ----------
  const certa = await hashDaSenha(env), segredo = pedido.headers.get('api-secret') || url.searchParams.get('secret'), ficha = /^Bearer (.+)$/.exec(pedido.headers.get('authorization') ?? '')?.[1] ?? url.searchParams.get('token');
  const quem = certa ? await identificar(certa, { segredo, token: ficha }) : {}, padrao = papeisPadrao(env);
  // A senha é conferida aqui, sem acordar o banco: com a cota estourada, a resposta continua certa.
  // null = só o banco sabe (é um token, ou um papel criado pela pessoa).
  const minhas = quem.admin ? TUDO : quem.errado ? [] : quem.token ? null : permissoesFixas(padrao);
  const barrar = () => Object.assign(new ErroPedido(401, 'Unauthorized'), { descricao: quem.token ? 'Este token não existe mais ou não tem permissão para isto.' : quem.errado ? 'Senha (API Secret) incorreta.' : 'Falta a senha (API Secret).' });
  const banco = env.NUVEM.get(env.NUVEM.idFromName('principal')), contados = () => { const n = naoContados; naoContados = 0; return n; };
  const chamar = async (exige, acao, extra = {}) => {
    if (minhas && exige && !pode(minhas, exige)) throw barrar();
    if (env.SIMULAR_COTA === 'sim') throw new Error('Exceeded allowed rows written in Durable Objects free tier.');
    const r = await banco.pedido({ acao, contados: contados(), ...(minhas ? {} : { exige, quem: { token: quem.token, padrao } }), ...extra });
    if (!r.ok) throw r.status === 401 ? barrar() : new ErroPedido(r.status, r.mensagem);
    return r.dados;
  };
  const autorizacao = async (f) => ({ ...(await assinar(certa, f.accessToken)), sub: f.sub, permissionGroups: f.permissionGroups });

  if (rota === '/api/v1/status' || rota === '/api/v1/status.js') {
    let config = { nome: 'Nightscout' }, authorized = null; // nome e limites só para quem pode ver; sem banco, responde com o padrão
    if (certa && (!minhas || pode(minhas, 'api:status:read'))) { try { const f = await chamar('api:status:read', 'ficha'); config = f.config; if (f.accessToken) authorized = await autorizacao(f); } catch { /* cota ou token inválido: segue com o padrão */ } }
    const corpo = status(env, config, VERSAO, authorized);
    if (rota.endsWith('.js')) return new Response(`this.serverSettings = ${JSON.stringify(corpo).replace(/</g, '\\u003c')};`, { headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store', ...CORS } });
    return json(corpo);
  }

  if (!certa) return json({ status: 500, message: 'Falta configurar a senha (API_SECRET) com 12 letras e números ou mais.' }, 500);

  if (rota === '/api/v1/adminnotifies') return json({ status: 200, message: { notifies: [], notifyCount: 0 } });
  if (rota === '/api/v1/verifyauth') {
    let p = minhas, achou = false;
    if (!p) { try { const f = await chamar(null, 'ficha'); p = f.permissoes; achou = !!f.accessToken; } catch { p = []; } }
    const canRead = pode(p, '*:*:read'), semNada = !quem.admin && !quem.token && !quem.errado;
    return json({ status: 200, message: { canRead, canWrite: pode(p, '*:*:write'), isAdmin: pode(p, '*:*:admin'), message: canRead && !semNada ? 'OK' : 'UNAUTHORIZED', rolefound: achou ? 'FOUND' : 'NOTFOUND', permissions: semNada ? 'DEFAULT' : 'ROLE' } });
  }

  if (rota === '/api/nuvem/ao-vivo') {
    if (pedido.headers.get('upgrade') !== 'websocket') return json({ status: 426, message: 'Use WebSocket.' }, 426);
    if (env.SIMULAR_COTA === 'sim') return respostaCota();
    const p = new Request(pedido); p.headers.set('x-contados', String(contados()));
    return banco.fetch(p);
  }

  const n = Number.parseInt(url.searchParams.get('count') ?? '', 10);
  const consulta = { filtros: lerFiltros(url.searchParams), ...(n > 0 ? { count: n } : {}) };
  const ler = metodo === 'GET', criar = metodo === 'POST', mudar = metodo === 'PUT', apagar = metodo === 'DELETE';
  let m;

  // ---------- Nossa página ----------
  if (rota === '/api/nuvem/painel') return json({ ...(await chamar('api:*:read', 'painel')), unidade: env.UNIDADE || 'mg/dl', agora: Date.now(), versao: VERSAO, oficial: NIGHTSCOUT, criador: env.CRIADOR || null });
  if (rota === '/api/nuvem/completo') return json(await chamar('api:*:read', 'completo'));
  if (rota === '/api/nuvem/cota') return json(await chamar('api:*:read', 'cota'));
  if (rota === '/api/nuvem/config') return json(ler ? await chamar('api:*:read', 'lerConfig') : await chamar('nuvem:config:update', 'gravarConfig', { corpo: await lerCorpo(pedido) }));
  if (rota === '/api/nuvem/relatorio') return json(await chamar('api:*:read', 'relatorio', { corpo: { dias: Number(url.searchParams.get('dias')), fuso: Number(url.searchParams.get('fuso')), de: url.searchParams.get('de'), ate: url.searchParams.get('ate') } }));

  // ---------- Pessoas, papéis e tokens (página Admin) ----------
  if ((m = /^\/api\/v2\/authorization\/(.+)$/.exec(rota))) {
    const [parte, resto] = [m[1].split('/')[0], decodeURIComponent(m[1].split('/').slice(1).join('/'))];
    if (parte === 'request' && ler) {
      const q = await identificar(certa, { token: resto }); if (!q.token) throw barrar();
      const r = await banco.pedido({ acao: 'ficha', contados: contados(), quem: { token: q.token, padrao } }); if (!r.ok || !r.dados.accessToken) throw barrar();
      return json(await autorizacao(r.dados));
    }
    if (parte === 'permissions' && ler) { await chamar('admin:api:permissions:read', 'nada'); return json(resto === 'trie' ? arvore() : PERMISSOES); }
    if (parte === 'debug' && ler) { await chamar(resto.replace(/^check\//, ''), 'nada'); return json({ check: true }); }
    const de = { subjects: ['Pessoa', 'pessoas', 'read'], roles: ['Papel', 'papeis', 'list'] }[parte];
    if (de) {
      if (ler) return json(await chamar(`admin:api:${parte}:${de[2]}`, de[1]));
      if (criar || mudar) return json(await chamar(`admin:api:${parte}:${criar ? 'create' : 'update'}`, 'gravar' + de[0], { corpo: await lerCorpo(pedido), id: criar ? 'novo' : undefined }));
      if (apagar && resto) return json(await chamar(`admin:api:${parte}:delete`, 'apagar' + de[0], { id: resto }));
    }
  }

  // ---------- API do Nightscout ----------
  if (rota === '/api/v1/experiments/test') { await chamar('authorization:debug:test', 'nada'); return json({ status: 'ok' }); }
  if ((m = /^\/api\/v1\/entries(?:\/(sgv|mbg|cal|current|\*|[0-9a-f]{24}))?$/.exec(rota))) {
    const id = m[1]?.length === 24 ? m[1] : null;
    if (criar) return json(await chamar('api:entries:create', 'gravarGlicemias', { corpo: await lerCorpo(pedido) }));
    if (m[1] === 'current') consulta.count = 1; else if (id) consulta.filtros.push({ campo: '_id', op: '$eq', valor: id }); else if (m[1] && m[1] !== '*') consulta.filtros.push({ campo: 'type', op: '$eq', valor: m[1] });
    if (apagar) return json(await chamar('api:entries:delete', 'apagarRegistros', { ...consulta, id, corpo: { tipo: 'sgv' } }));
    if (ler) {
      const lista = await chamar('api:entries:read', 'lerGlicemias', { ...consulta, id });
      if (querJson) return json(lista);
      return new Response(textoEntradas(lista, '\t'), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...CORS } });
    }
  }
  if ((m = /^\/api\/v1\/treatments(?:\/([\w-]+|\*))?$/.exec(rota))) {
    const id = m[1] && m[1] !== '*' ? m[1] : null;
    if (ler) { if (id) consulta.filtros.push({ campo: '_id', op: '$eq', valor: id }); return json(await chamar('api:treatments:read', 'lerTratamentos', consulta)); }
    if (apagar) return json(id ? await chamar('api:treatments:delete', 'apagarTratamento', { id }) : await chamar('api:treatments:delete', 'apagarRegistros', { ...consulta, corpo: { tipo: 'trat' } }));
    if (criar || mudar) return json(await chamar(`api:treatments:${criar ? 'create' : 'update'}`, 'gravarTratamentos', { corpo: await lerCorpo(pedido) }));
  }
  if ((m = /^\/api\/v1\/devicestatus(?:\/(\*|[0-9a-f]{24}))?$/.exec(rota))) {
    const id = m[1] && m[1] !== '*' ? m[1] : null; if (id) consulta.filtros.push({ campo: '_id', op: '$eq', valor: id });
    if (ler) return json(await chamar('api:devicestatus:read', 'lerStatus', consulta));
    if (criar) return json(await chamar('api:devicestatus:create', 'gravarStatus', { corpo: await lerCorpo(pedido) }));
    if (apagar) return json(await chamar('api:devicestatus:delete', 'apagarRegistros', { ...consulta, id, corpo: { tipo: 'status', tudo: m[1] === '*' && !consulta.filtros.length } }));
  }
  if ((m = /^\/api\/v1\/profiles?(?:\/(current|[0-9a-f]{24}))?$/.exec(rota))) {
    if (apagar) return json(m[1] ? await chamar('api:profile:delete', 'apagarPerfil', { id: m[1] }) : await chamar('api:profile:delete', 'podarPerfis', { count: Number(url.searchParams.get('keep')) }));
    if (criar || mudar) return json(await chamar(`api:profile:${criar ? 'create' : 'update'}`, 'gravarPerfil', { corpo: await lerCorpo(pedido) }));
    if (ler) { const p = await chamar('api:profile:read', 'lerPerfil', { ...consulta, corpo: { crescente: url.searchParams.get('sort[startDate]') === '1' } }); return json(m[1] === 'current' ? p[0] ?? null : p); }
  }
  if ((m = /^\/api\/v1\/food(?:\/(quickpicks|regular|[0-9a-f]{24}))?$/.exec(rota))) {
    if (ler) return json(await chamar('api:food:read', 'alimentos', { corpo: { quais: m[1] } }));
    if (criar || mudar) return json(await chamar(`api:food:${criar ? 'create' : 'update'}`, 'gravarAlimentos', { corpo: await lerCorpo(pedido) }));
    if (apagar && m[1]) return json(await chamar('api:food:delete', 'apagarAlimento', { id: m[1] }));
  }
  if ((m = /^\/api\/v2\/properties(?:\/([\w,]+))?$/.exec(rota)) && ler) {
    const tudo = await chamar('api:entries,treatments:read', 'propriedades');
    return json(m[1] ? Object.fromEntries(m[1].split(',').filter((k) => k in tudo).map((k) => [k, tudo[k]])) : tudo);
  }
  if (rota === '/pebble' && ler) return json(await chamar('api:pebble,entries:read', 'pebble', { count: Math.min(consulta.count ?? 1, 288) }));
  return json({ status: 404, message: 'Esta parte do Nightscout ainda não existe neste protótipo.' }, 404);
}

export default {
  async fetch(pedido, env) {
    naoContados++;
    const url = new URL(pedido.url);
    try {
      const r = await rotear(pedido, env, url);
      return pedido.method === 'HEAD' ? new Response(null, r) : r;
    } catch (e) {
      if (e instanceof ErroPedido) return json({ status: e.status, message: e.message, ...(e.descricao ? { description: e.descricao } : {}) }, e.status);
      if (ehErroDeCota(e)) return respostaCota();
      console.error('erro inesperado:', e?.message);
      return json({ status: 500, message: 'Erro no servidor. Tente de novo em instantes.' }, 500);
    }
  },
};
