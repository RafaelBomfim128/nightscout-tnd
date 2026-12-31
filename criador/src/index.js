// Criador: instala o Nightscout na conta Cloudflare da própria pessoa.
// Não guarda nada: a autorização vive só em um cookie cifrado, por até 1 hora, e é cancelada no fim.
const API = 'https://api.cloudflare.com/client/v4', DASH = 'https://dash.cloudflare.com/oauth2';
const ETIQUETA = 'tnd-nuvem', DATA_COMPATIVEL = '2026-12-01', MIGRACAO = 'v1', SENHAS = ['API_SECRET', 'API_SECRET_HASH'];

class Erro extends Error { constructor(codigo, mensagem, status = 400) { super(mensagem); this.codigo = codigo; this.status = status; } }
const json = (d, status = 200, extra = {}) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra } });

// ---------- Cifra ----------
const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const deB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
async function chave(env) {
  const bruto = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('criador-sessao:' + env.CLIENTE_SEGREDO));
  return crypto.subtle.importKey('raw', bruto, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function fechar(env, tipo, dados, segundos) {
  const iv = crypto.getRandomValues(new Uint8Array(12)), texto = new TextEncoder().encode(JSON.stringify({ ...dados, ate: Date.now() + segundos * 1000 }));
  return b64(iv) + '.' + b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(tipo) }, await chave(env), texto));
}
async function abrir(env, tipo, texto) {
  try {
    const [iv, corpo] = String(texto).split('.');
    const d = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: deB64(iv), additionalData: new TextEncoder().encode(tipo) }, await chave(env), deB64(corpo))));
    return d.ate > Date.now() ? d : null;
  } catch { return null; }
}
const biscoito = (nome, valor, segundos) => `__Host-${nome}=${valor}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${segundos}`;
const lerBiscoito = (p, nome) => (p.headers.get('cookie') ?? '').split(/;\s*/).find((c) => c.startsWith(`__Host-${nome}=`))?.slice(nome.length + 8);

// ---------- Entrar com a Cloudflare ----------
async function entrar(url, env) {
  const estado = b64(crypto.getRandomValues(new Uint8Array(24))), verificador = b64(crypto.getRandomValues(new Uint8Array(32)));
  const ir = new URL(DASH + '/auth');
  const desafio = b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verificador)));
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: env.CLIENTE_ID, redirect_uri: url.origin + '/api/volta', scope: env.ESCOPOS, state: estado, code_challenge: desafio, code_challenge_method: 'S256' })) ir.searchParams.set(k, v);
  return new Response(null, { status: 302, headers: { location: ir.href, 'cache-control': 'no-store', 'set-cookie': biscoito('ida', await fechar(env, 'ida', { estado, verificador }, 900), 900) } });
}

async function voltar(pedido, url, env) {
  const ir = (motivo, extra = []) => { const h = new Headers({ location: '/' + (motivo ? '?erro=' + motivo : '?etapa=escolher'), 'cache-control': 'no-store' }); h.append('set-cookie', biscoito('ida', '', 0)); for (const c of extra) h.append('set-cookie', c); return new Response(null, { status: 302, headers: h }); };
  const ida = await abrir(env, 'ida', lerBiscoito(pedido, 'ida'));
  if (url.searchParams.get('error')) return ir(url.searchParams.get('error') === 'access_denied' ? 'recusou' : 'autorizacao');
  if (!ida || ida.estado !== url.searchParams.get('state') || !url.searchParams.get('code')) return ir('expirou');
  const r = await fetch(DASH + '/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: url.searchParams.get('code'), redirect_uri: url.origin + '/api/volta', client_id: env.CLIENTE_ID, client_secret: env.CLIENTE_SEGREDO, code_verifier: ida.verificador }),
  });
  const t = await r.json().catch(() => ({}));
  if (!r.ok || !t.access_token) { console.warn('troca do código recusada:', r.status, t.error); return ir('autorizacao'); }
  const vale = Math.min(Number(t.expires_in) || 3600, 3600), sessao = await fechar(env, 'sessao', { token: t.access_token }, vale);
  if (sessao.length > 3800) return ir('autorizacao');
  return ir('', [biscoito('sessao', sessao, vale)]);
}

async function sair(pedido, env) {
  const s = await abrir(env, 'sessao', lerBiscoito(pedido, 'sessao'));
  if (s) await fetch(DASH + '/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: s.token, client_id: env.CLIENTE_ID, client_secret: env.CLIENTE_SEGREDO }) }).catch(() => {});
  return json({ ok: true }, 200, { 'set-cookie': biscoito('sessao', '', 0) });
}

// ---------- Conversa com a Cloudflare ----------
function traduzir(status, erros) {
  const cod = erros?.[0]?.code, texto = String(erros?.[0]?.message ?? '');
  if (cod === 10034 || /verif.{0,20}email|email.{0,30}verif/i.test(texto)) return new Erro('email', 'Falta confirmar o seu e-mail na Cloudflare. Abra a mensagem que ela enviou, toque no link e tente de novo.', 409);
  if (status === 401) return new Erro('sessao', 'A autorização terminou. Entre com a Cloudflare de novo.', 401);
  if (status === 403) return new Erro('permissao', 'Esta conta não deu a permissão necessária. Entre de novo e autorize todos os itens.', 403);
  if (status === 429) return new Erro('espera', 'A Cloudflare pediu para esperar um pouco. Tente de novo em alguns minutos.', 429);
  return new Erro('cloudflare', `A Cloudflare não aceitou esta etapa${cod ? ` (código ${cod})` : ''}. Tente de novo; se continuar, mande uma foto desta tela no grupo.`, 502);
}
async function cf(token, caminho, opcoes = {}) {
  const r = await fetch(API + caminho, { ...opcoes, headers: { authorization: 'Bearer ' + token, ...(typeof opcoes.body === 'string' ? { 'content-type': 'application/json' } : {}), ...opcoes.headers } });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.success) { if (opcoes.aceitar?.(r.status, j?.errors)) return null; console.warn('cloudflare recusou:', opcoes.method ?? 'GET', caminho.replace(/[0-9a-f]{32}/, '…'), r.status, j?.errors?.[0]?.code); throw traduzir(r.status, j?.errors); }
  return opcoes.inteira ? { status: r.status, result: j.result } : j.result;
}
const conta = (id) => { if (!/^[0-9a-f]{32}$/.test(id ?? '')) throw new Erro('dados', 'Conta inválida.'); return `/accounts/${id}`; };
const nomeOk = (n) => { if (!/^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])$/.test(n ?? '') || n.includes('--')) throw new Erro('nome', 'Use de 3 a 30 letras minúsculas, números ou traço, sem acento.'); return n; };
const subdominio = (token, id) => cf(token, `${conta(id)}/workers/subdomain`, { aceitar: (s, e) => s === 404 || e?.some((x) => x.code === 10007) }).then((r) => r?.subdomain ?? null);
const ajustes = (token, id, nome) => cf(token, `${conta(id)}/workers/scripts/${encodeURIComponent(nome)}/settings`);

async function contas(token) {
  const lista = await cf(token, '/accounts?per_page=20');
  let resta = 30; // no plano grátis são 50 chamadas por pedido, contando as outras daqui
  return Promise.all(lista.slice(0, 5).map(async (c) => {
    const [sub, scripts] = await Promise.all([subdominio(token, c.id), cf(token, `${conta(c.id)}/workers/scripts`)]);
    const programas = (await Promise.all((scripts ?? []).map(async (s) => {
      if (!s.migration_tag && !s.tags?.includes(ETIQUETA)) return null; // sem banco: não é um Nightscout
      if (resta-- <= 0) return null;
      const b = (await ajustes(token, c.id, s.id).catch(() => null))?.bindings ?? [];
      if (b.some((x) => x.name === 'NUVEM')) return { nome: s.id, nosso: true, versao: b.find((x) => x.name === 'VERSAO_INSTALADA')?.text ?? null };
      return b.some((x) => x.name === 'ENTRY_STORE') ? { nome: s.id, nosso: false } : null;
    }))).filter(Boolean);
    return { id: c.id, nome: c.name, subdominio: sub, programas, usados: (scripts ?? []).map((s) => s.id) };
  }));
}

// ---------- Instalação em três passos ----------
const doPacote = async (env, url, arquivo) => { const r = await env.ASSETS.fetch(new URL('/pacote/' + arquivo, url)); if (!r.ok) throw new Erro('pacote', 'O pacote de instalação não está completo. Avise no grupo.', 500); return r; };

async function inicio(env, url, token, { conta: id, nome, atualizar }) {
  nomeOk(nome);
  const existe = (await cf(token, `${conta(id)}/workers/scripts`)).find((s) => s.id === nome);
  if (existe && !atualizar) throw new Erro('nome', 'Você já tem um programa com este nome nesta conta. Escolha outro.', 409);
  if (atualizar && !(existe && (await ajustes(token, id, nome)).bindings?.some((b) => b.name === 'NUVEM'))) throw new Erro('nome', 'Não achei este Nightscout na conta escolhida.', 404);
  let sub = await subdominio(token, id);
  for (let i = 0; !sub && i < 3; i++) {
    const letras = 'abcdefghjkmnpqrstuvwxyz23456789', sorteio = 'tnd-' + [...crypto.getRandomValues(new Uint8Array(7))].map((x) => letras[x % letras.length]).join('');
    sub = (await cf(token, `${conta(id)}/workers/subdomain`, { method: 'PUT', body: JSON.stringify({ subdomain: sorteio }), aceitar: (s) => s === 409 }))?.subdomain ?? null;
  }
  if (!sub) throw new Erro('cloudflare', 'Não consegui criar o endereço gratuito. Tente de novo em alguns minutos.', 502);
  const pacote = await (await doPacote(env, url, 'pacote.json')).json();
  const s = await cf(token, `${conta(id)}/workers/scripts/${nome}/assets-upload-session`, { method: 'POST', body: JSON.stringify({ manifest: pacote.lista }) });
  const lotes = s.buckets ?? [];
  return { endereco: `https://${nome}.${sub}.workers.dev`, versao: pacote.versao, lotes, andamento: await fechar(env, 'envio', { id, nome, jwt: s.jwt, pronto: lotes.length === 0, migracao: existe?.migration_tag ?? null, atualizar: !!atualizar }, 3300) };
}

async function lote(env, url, { andamento, arquivos }) {
  const a = await abrir(env, 'envio', andamento);
  if (!a) throw new Erro('sessao', 'A instalação demorou demais. Comece de novo; nada foi perdido.', 401);
  const { limite, tamanhos, juntos } = await (await doPacote(env, url, 'pacote.json')).json();
  if (!Array.isArray(arquivos) || !arquivos.length || arquivos.some((h) => !Object.hasOwn(tamanhos, h))) throw new Erro('dados', 'Lista de arquivos inválida.');
  const fim = new TextEncoder().encode(`--${limite}--\r\n`), { readable, writable } = new FixedLengthStream(arquivos.reduce((s, h) => s + tamanhos[h], fim.length));
  const pequenos = arquivos.filter((h) => Object.hasOwn(juntos, h)), grandes = arquivos.filter((h) => !Object.hasOwn(juntos, h));
  let falha = null;
  const montar = (async () => {
    for (const h of grandes) await (await doPacote(env, url, `p/${h}.txt`)).body.pipeTo(writable, { preventClose: true });
    const w = writable.getWriter();
    if (pequenos.length) { const todos = await (await doPacote(env, url, 'juntos.txt')).arrayBuffer(); const um = new Uint8Array(pequenos.reduce((s, h) => s + tamanhos[h], 0)); let i = 0; for (const h of pequenos) { um.set(new Uint8Array(todos, juntos[h], tamanhos[h]), i); i += tamanhos[h]; } await w.write(um); }
    await w.write(fim); await w.close();
  })().catch(async (e) => { falha = e; await writable.abort(e).catch(() => {}); }); // sem isto, o erro daqui esconderia a resposta da Cloudflare
  const [r] = await Promise.all([cf(a.jwt, `${conta(a.id)}/workers/assets/upload?base64=true`, { method: 'POST', body: readable, headers: { 'content-type': `multipart/form-data; boundary=${limite}` }, inteira: true }).catch((e) => { throw e instanceof Erro ? e : falha ?? e; }), montar]);
  if (falha) throw falha;
  if (!r.result?.jwt) return { andamento, pronto: false };
  return { andamento: await fechar(env, 'envio', { ...a, jwt: r.result.jwt, pronto: true }, 3300), pronto: true };
}

async function fimDaInstalacao(env, url, token, { andamento, senha }) {
  const a = await abrir(env, 'envio', andamento);
  if (!a?.pronto) throw new Erro('sessao', 'A instalação não terminou de enviar os arquivos. Comece de novo; nada foi perdido.', 401);
  if (senha !== undefined && !/^[0-9a-f]{40}$/.test(senha)) throw new Erro('dados', 'Senha em formato inválido.');
  if (!senha && !a.atualizar) throw new Erro('dados', 'Falta a senha.');
  const [programa, pacote] = await Promise.all([doPacote(env, url, 'programa.txt').then((r) => r.text()), doPacote(env, url, 'pacote.json').then((r) => r.json())]);
  const fixos = [{ type: 'durable_object_namespace', name: 'NUVEM', class_name: 'Nuvem' }, { type: 'plain_text', name: 'VERSAO_INSTALADA', text: pacote.versao }, { type: 'plain_text', name: 'CRIADOR', text: url.origin }];
  let ligacoes = [...fixos, { type: 'plain_text', name: 'UNIDADE', text: 'mg/dl' }, { type: 'plain_text', name: 'LEITURA_PUBLICA', text: 'nao' }];
  if (a.atualizar) { // mantém senha e ajustes que já estão lá
    const atuais = (await ajustes(token, a.id, a.nome)).bindings ?? [];
    ligacoes = [...fixos, ...atuais.filter((b) => !fixos.some((f) => f.name === b.name) && !(senha && SENHAS.includes(b.name))).map((b) => ({ type: 'inherit', name: b.name }))];
  }
  if (senha) ligacoes.push({ type: 'secret_text', name: 'API_SECRET_HASH', text: senha });
  const corpo = new FormData();
  corpo.append('metadata', JSON.stringify({
    main_module: 'programa.mjs', compatibility_date: DATA_COMPATIVEL, bindings: ligacoes, tags: [ETIQUETA],
    assets: { jwt: a.jwt, config: { html_handling: 'auto-trailing-slash', not_found_handling: 'none', run_worker_first: ['/api/*', '/pebble'] } },
    ...(a.migracao === MIGRACAO ? {} : { migrations: { new_tag: MIGRACAO, new_sqlite_classes: ['Nuvem'] } }),
  }));
  corpo.append('programa.mjs', new Blob([programa], { type: 'application/javascript+module' }), 'programa.mjs');
  await cf(token, `${conta(a.id)}/workers/scripts/${a.nome}`, { method: 'PUT', body: corpo });
  await cf(token, `${conta(a.id)}/workers/scripts/${a.nome}/subdomain`, { method: 'POST', body: JSON.stringify({ enabled: true, previews_enabled: false }) });
  return { ok: true, versao: pacote.versao };
}

export default {
  async fetch(pedido, env) {
    const url = new URL(pedido.url), rota = url.pathname;
    try {
      if (!env.CLIENTE_ID || !env.CLIENTE_SEGREDO) return rota === '/api/entrar' || rota === '/api/volta' ? new Response(null, { status: 302, headers: { location: '/?erro=configurar' } }) : json({ erro: 'configurar', mensagem: 'O criador ainda não foi ligado à Cloudflare.' }, 503);
      if (pedido.method === 'GET' && rota === '/api/entrar') return await entrar(url, env);
      if (pedido.method === 'GET' && rota === '/api/volta') return await voltar(pedido, url, env);
      // Pedidos da própria página: outro site não consegue mandar este cabeçalho nem esta origem.
      if (pedido.headers.get('x-criador') !== '1' || (pedido.method === 'POST' && pedido.headers.get('origin') !== url.origin)) return json({ erro: 'origem', mensagem: 'Pedido recusado.' }, 403);
      if (pedido.method === 'POST' && rota === '/api/sair') return await sair(pedido, env);
      const sessao = await abrir(env, 'sessao', lerBiscoito(pedido, 'sessao'));
      if (!sessao) throw new Erro('sessao', 'Entre com a Cloudflare para continuar.', 401);
      if (pedido.method === 'GET' && rota === '/api/contas') return json(await contas(sessao.token));
      const corpo = pedido.method === 'POST' ? await pedido.json().catch(() => { throw new Erro('dados', 'Pedido inválido.'); }) : null;
      if (corpo && rota === '/api/instalar/inicio') return json(await inicio(env, url, sessao.token, corpo));
      if (corpo && rota === '/api/instalar/lote') return json(await lote(env, url, corpo));
      if (corpo && rota === '/api/instalar/fim') return json(await fimDaInstalacao(env, url, sessao.token, corpo));
      return json({ erro: 'rota', mensagem: 'Não encontrado.' }, 404);
    } catch (e) {
      if (e instanceof Erro) return json({ erro: e.codigo, mensagem: e.message }, e.status);
      console.error('erro inesperado:', rota, e?.name, e?.message);
      return json({ erro: 'interno', mensagem: `Algo deu errado aqui. Tente de novo em instantes. Se continuar, mande uma foto desta tela no grupo, sem a senha (código: ${rota.split('/').at(-1)}).` }, 500);
    }
  },
};
