import { ErroPedido, iguais, lerFiltros, sha1, textoEntradas } from './formato.js';
export { Nuvem } from './nuvem.js';

const VERSAO = '0.2.0';
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, accept, api-secret, if-modified-since',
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

async function senhaCerta(pedido, url, env) {
  const enviada = pedido.headers.get('api-secret') || url.searchParams.get('secret') || '';
  if (!enviada) return null;
  const certa = await sha1(env.API_SECRET);
  return iguais(enviada.toLowerCase(), certa) || iguais(await sha1(enviada), certa);
}

async function lerCorpo(pedido) {
  const texto = await pedido.text();
  if (texto.length > 2_000_000) throw new ErroPedido(413, 'Envio grande demais. Mande em partes menores.');
  try { return JSON.parse(texto); } catch { throw new ErroPedido(400, 'O envio não está em JSON.'); }
}

function status(env) {
  const agora = new Date();
  return {
    status: 'ok', name: 'nightscout', version: '15.0.0', servidor: `nuvem-tnd ${VERSAO}`,
    serverTime: agora.toISOString(), serverTimeEpoch: agora.getTime(), apiEnabled: true, careportalEnabled: true, boluscalcEnabled: false,
    settings: { units: env.UNIDADE || 'mg/dl', timeFormat: 24, customTitle: 'Nightscout', language: 'pt', theme: 'colors', enable: ['careportal', 'delta', 'direction', 'upbat', 'dbsize'], authDefaultRoles: env.LEITURA_PUBLICA === 'sim' ? 'readable' : 'denied', thresholds: { bgHigh: 250, bgTargetTop: 180, bgTargetBottom: 70, bgLow: 54 } },
    extendedSettings: {}, authorized: null, runtimeState: 'loaded',
  };
}

async function rotear(pedido, env, url) {
  const metodo = pedido.method === 'HEAD' ? 'GET' : pedido.method;
  if (metodo === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  let rota = url.pathname.replace(/\/{2,}/g, '/').replace(/\/$/, '');
  const querJson = /\.json$/.test(rota) || /json/.test(pedido.headers.get('accept') ?? '');
  rota = rota.replace(/\.json$/, '');

  // Quem abre o endereço do xDrip no navegador vai para a página.
  if (/^\/api(\/v1)?$/.test(rota) && metodo === 'GET') return Response.redirect(url.origin + '/', 302);
  if (rota === '/api/v1/status') return json(status(env));
  if (!env.API_SECRET || env.API_SECRET.length < 12) return json({ status: 500, message: 'Falta configurar a senha (API_SECRET) com 12 letras e números ou mais.' }, 500);

  const autorizado = await senhaCerta(pedido, url, env);
  const podeLer = autorizado === true || env.LEITURA_PUBLICA === 'sim';

  // A senha é conferida aqui, sem depender do banco: com a cota estourada, a resposta continua certa.
  if (rota === '/api/v1/verifyauth') {
    return json({ status: 200, message: { canRead: podeLer, canWrite: autorizado === true, isAdmin: autorizado === true, message: autorizado ? 'OK' : 'UNAUTHORIZED', rolefound: autorizado ? 'FOUND' : 'NOTFOUND', permissions: autorizado ? 'ROLE' : 'DEFAULT' } });
  }

  const banco = env.NUVEM.get(env.NUVEM.idFromName('principal'));
  const contados = () => { const n = naoContados; naoContados = 0; return n; };
  if (rota === '/api/nuvem/ao-vivo') {
    if (pedido.headers.get('upgrade') !== 'websocket') return json({ status: 426, message: 'Use WebSocket.' }, 426);
    if (env.SIMULAR_COTA === 'sim') return respostaCota();
    const p = new Request(pedido); p.headers.set('x-contados', String(contados()));
    return banco.fetch(p);
  }

  const semSenha = () => json({ status: 401, message: 'Unauthorized', description: autorizado === false ? 'Senha (API Secret) incorreta.' : 'Falta a senha (API Secret).' }, 401);
  if (metodo === 'GET' ? !podeLer : autorizado !== true) return semSenha();

  const chamar = async (acao, extra = {}) => {
    if (env.SIMULAR_COTA === 'sim') throw new Error('Exceeded allowed rows written in Durable Objects free tier.');
    const r = await banco.pedido({ acao, contados: contados(), ...extra });
    if (!r.ok) throw new ErroPedido(r.status, r.mensagem);
    return r.dados;
  };
  const n = Number.parseInt(url.searchParams.get('count') ?? '', 10);
  const consulta = { filtros: lerFiltros(url.searchParams), ...(n > 0 ? { count: n } : {}) };

  if (rota === '/api/v1/experiments/test') return json({ status: 'ok' });
  if (rota === '/api/v1/adminnotifies') return json({ status: 200, message: { notifies: [], notifyCount: 0 } });
  if (rota === '/api/nuvem/painel') return json({ ...(await chamar('painel')), unidade: env.UNIDADE || 'mg/dl', agora: Date.now() });
  if (rota === '/api/nuvem/cota') return json(await chamar('cota'));
  if (rota === '/api/nuvem/config') return json(metodo === 'GET' ? await chamar('lerConfig') : await chamar('gravarConfig', { corpo: await lerCorpo(pedido) }));
  if (rota === '/api/nuvem/relatorio') return json(await chamar('relatorio', { corpo: { dias: Number(url.searchParams.get('dias')), fuso: Number(url.searchParams.get('fuso')) } }));

  let m;
  if ((m = /^\/api\/v1\/entries(?:\/(sgv|mbg|cal|current))?$/.exec(rota))) {
    if (metodo === 'POST') return json(await chamar('gravarGlicemias', { corpo: await lerCorpo(pedido) }));
    if (metodo !== 'GET') return json({ status: 501, message: 'Apagar glicemias ainda não está disponível.' }, 501);
    if (m[1] === 'current') consulta.count = 1;
    if (m[1] && m[1] !== 'current') consulta.filtros.push({ campo: 'type', op: '$eq', valor: m[1] });
    const lista = await chamar('lerGlicemias', consulta);
    if (querJson) return json(lista);
    return new Response(textoEntradas(lista, '\t'), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...CORS } });
  }
  if ((m = /^\/api\/v1\/treatments(?:\/([\w-]+))?$/.exec(rota))) {
    if (metodo === 'GET') { if (m[1]) consulta.filtros.push({ campo: '_id', op: '$eq', valor: m[1] }); return json(await chamar('lerTratamentos', consulta)); }
    if (metodo === 'DELETE') { if (!m[1]) throw new ErroPedido(400, 'Diga qual tratamento apagar.'); return json(await chamar('apagarTratamento', { id: m[1] })); }
    return json(await chamar('gravarTratamentos', { corpo: await lerCorpo(pedido) }));
  }
  if (rota === '/api/v1/devicestatus') {
    if (metodo === 'GET') return json(await chamar('lerStatus', consulta));
    if (metodo === 'POST') return json(await chamar('gravarStatus', { corpo: await lerCorpo(pedido) }));
  }
  if (rota === '/api/v1/profile' || rota === '/api/v1/profiles' || rota === '/api/v1/profile/current') {
    if (metodo === 'POST' || metodo === 'PUT') return json(await chamar('gravarPerfil', { corpo: await lerCorpo(pedido) }));
    if (metodo === 'GET') { const p = await chamar('lerPerfil'); return json(rota.endsWith('current') ? p[0] ?? null : p); }
  }
  if ((m = /^\/api\/v2\/properties(?:\/([\w,]+))?$/.exec(rota)) && metodo === 'GET') {
    const tudo = await chamar('propriedades');
    return json(m[1] ? Object.fromEntries(m[1].split(',').filter((k) => k in tudo).map((k) => [k, tudo[k]])) : tudo);
  }
  if (rota === '/pebble' && metodo === 'GET') return json(await chamar('pebble', { count: Math.min(consulta.count ?? 1, 288) }));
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
      if (e instanceof ErroPedido) return json({ status: e.status, message: e.message }, e.status);
      if (ehErroDeCota(e)) return respostaCota();
      console.error('erro inesperado:', e?.message);
      return json({ status: 500, message: 'Erro no servidor. Tente de novo em instantes.' }, 500);
    }
  },
};
