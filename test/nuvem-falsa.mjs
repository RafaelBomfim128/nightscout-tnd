// Cloudflare de mentira: guarda o que recebe e recusa o que a verdadeira recusaria.
import { randomBytes } from 'node:crypto';
export const CONTA = 'a'.repeat(32), TOKEN = 'token-de-mentira', CLIENTE = { CLIENTE_ID: 'cliente-teste', CLIENTE_SEGREDO: 'segredo-de-mentira', ESCOPOS: 'workers-scripts.admin' };
export function nuvemFalsa({ sub = null, emailPendente = false, scripts = {}, porLote = 1000 } = {}) {
  const n = { sub, scripts, sessoes: {}, arquivos: new Map(), codigos: {}, revogados: [], pedidos: [], emailPendente, porLote };
  const ok = (result, status = 200) => Response.json({ success: true, errors: [], result }, { status }), nao = (status, code, message) => Response.json({ success: false, errors: [{ code, message }], result: null }, { status });
  n.atender = async (p) => {
    const u = new URL(p.url), r = u.pathname.replace('/client/v4', ''), aut = p.headers.get('authorization'); n.pedidos.push(`${p.method} ${u.host}${u.pathname}`);
    if (u.host === 'dash.cloudflare.com' && r === '/oauth2/token') {
      const f = new URLSearchParams(await p.text()), c = n.codigos[f.get('code')]; delete n.codigos[f.get('code')];
      const { createHash } = await import('node:crypto'), des = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
      if (!c || c.desafio !== des || c.volta !== f.get('redirect_uri') || f.get('client_secret') !== CLIENTE.CLIENTE_SEGREDO) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({ access_token: TOKEN, token_type: 'bearer', expires_in: 3600 });
    }
    if (u.host === 'dash.cloudflare.com' && r === '/oauth2/revoke') { n.revogados.push(new URLSearchParams(await p.text()).get('token')); return new Response(null, { status: 200 }); }
    const envio = r === `/accounts/${CONTA}/workers/assets/upload`;
    if (!envio && aut !== `Bearer ${TOKEN}`) return nao(401, 10000, 'Authentication error');
    if (r === '/accounts') return ok([{ id: CONTA, name: 'Conta de teste' }]);
    if (r === `/accounts/${CONTA}/workers/subdomain`) { if (p.method === 'GET') return n.sub ? ok({ subdomain: n.sub }) : nao(404, 10007, 'no subdomain'); if (n.emailPendente) return nao(403, 10034, 'You need to verify your email address to use Workers.'); n.sub = (await p.json()).subdomain; return ok({ subdomain: n.sub }); }
    if (r === `/accounts/${CONTA}/workers/scripts`) return ok(Object.entries(n.scripts).map(([id, s]) => ({ id, migration_tag: s.tag, tags: s.tags })));
    let m;
    if ((m = /\/scripts\/([\w-]+)\/settings$/.exec(r))) return n.scripts[m[1]] ? ok({ bindings: n.scripts[m[1]].bindings.map(({ text, ...b }) => (b.type === 'secret_text' ? b : { ...b, text })) }) : nao(404, 10007, 'not found');
    if ((m = /\/scripts\/([\w-]+)\/assets-upload-session$/.exec(r))) {
      const { manifest } = await p.json(), falta = new Set();
      for (const [k, v] of Object.entries(manifest)) { if (!k.startsWith('/') || !/^[0-9a-f]{32}$/.test(v.hash) || !(v.size >= 0)) return nao(400, 10304, 'manifest'); if (!n.arquivos.has(v.hash)) falta.add(v.hash); }
      const id = randomBytes(8).toString('hex'), l = [...falta], buckets = []; while (l.length) buckets.push(l.splice(0, n.porLote));
      n.sessoes[id] = { script: m[1], manifest, falta }; return ok({ jwt: (buckets.length ? 'envio.' : 'fim.') + id, buckets });
    }
    if (envio) {
      const s = n.sessoes[aut?.replace('Bearer envio.', '')]; if (!s) return nao(401, 10000, 'jwt');
      if (u.searchParams.get('base64') !== 'true' || !(Number(p.headers.get('content-length')) > 0)) return nao(400, 1, 'sem tamanho');
      for (const [hash, f] of await p.formData()) { const bytes = Buffer.from(await f.text(), 'base64'), dono = Object.values(s.manifest).find((x) => x.hash === hash); if (!dono || dono.size !== bytes.length) return nao(400, 2, 'tamanho errado'); n.arquivos.set(hash, { bytes, tipo: f.type }); s.falta.delete(hash); }
      return s.falta.size ? ok({}, 202) : ok({ jwt: 'fim.' + aut.replace('Bearer envio.', '') }, 201);
    }
    if ((m = /\/scripts\/([\w-]+)\/subdomain$/.exec(r))) { n.scripts[m[1]].ligado = (await p.json()).enabled; return ok({}); }
    if ((m = /\/scripts\/([\w-]+)$/.exec(r)) && p.method === 'PUT') {
      const f = await p.formData(), meta = JSON.parse(f.get('metadata')), s = n.sessoes[meta.assets.jwt.replace('fim.', '')], velho = n.scripts[m[1]];
      if (!meta.assets.jwt.startsWith('fim.') || s?.script !== m[1] || s.falta.size) return nao(400, 3, 'arquivos incompletos');
      if (velho?.tag && meta.migrations?.new_tag === velho.tag) return nao(400, 10074, 'migração repetida'); if (!velho?.tag && !meta.migrations) return nao(400, 10061, 'classe sem migração');
      const bindings = []; for (const b of meta.bindings) { if (bindings.some((x) => x.name === b.name)) return nao(400, 10021, 'ligação repetida'); const v = b.type === 'inherit' ? velho?.bindings.find((x) => x.name === b.name) : b; if (!v) return nao(400, 10057, 'nada para herdar'); bindings.push(v); }
      n.scripts[m[1]] = { ...velho, tag: meta.migrations?.new_tag ?? velho.tag, tags: meta.tags, bindings, codigo: await f.get(meta.main_module).text(), manifest: s.manifest, config: meta.assets.config, data: meta.compatibility_date }; return ok({ id: m[1] });
    }
    return nao(404, 7000, 'rota ' + r);
  };
  return n;
}
