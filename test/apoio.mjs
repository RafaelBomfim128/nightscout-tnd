import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

export const SENHA = 'senhadeteste1234'; // só para os testes locais
export const HASH = createHash('sha1').update(SENHA).digest('hex');
export const MIN = 60_000, HORA = 60 * MIN, DIA = 24 * HORA;

const r = await build({ entryPoints: ['src/index.js'], bundle: true, format: 'esm', write: false, external: ['cloudflare:workers'] });
export async function subir(bindings = {}, persistir) {
  const mf = new Miniflare({ ...convertV4MiniflareOptions({
    modules: [{ type: 'ESModule', path: 'index.mjs', contents: r.outputFiles[0].text }], compatibilityDate: '2026-12-01',
    bindings: { API_SECRET: SENHA, LEITURA_PUBLICA: 'nao', ...bindings },
    durableObjects: { NUVEM: { className: 'Nuvem', useSQLite: true } },
  }), ...(persistir ? { resourcePersistencePath: persistir } : {}) });
  const f = async (rota, { senha = HASH, corpo, method = corpo ? 'POST' : 'GET', headers = {} } = {}) => {
    const x = await mf.dispatchFetch('https://ns.test' + rota, { method, headers: { ...(senha ? { 'api-secret': senha } : {}), accept: 'application/json', ...headers }, ...(corpo ? { body: JSON.stringify(corpo) } : {}) });
    const t = await x.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { status: x.status, j, h: x.headers };
  };
  return { mf, f, cota: async () => (await f('/api/nuvem/cota')).j };
}
export const sgv = (ms, v = 120, extra = {}) => ({ type: 'sgv', sgv: v, date: ms, dateString: new Date(ms).toISOString(), direction: 'Flat', device: 'xDrip', ...extra });
