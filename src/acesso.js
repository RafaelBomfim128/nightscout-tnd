// Quem pode o quê: papéis, pessoas com token e a ficha temporária (JWT), com as mesmas regras do Nightscout.
import shiroTrie from './nightscout/shiro-trie.js';
import { iguais, sha1 } from './formato.js';

export const PAPEIS = [
  { name: 'admin', permissions: ['*'] }, { name: 'denied', permissions: [] }, { name: 'status-only', permissions: ['api:status:read'] }, { name: 'readable', permissions: ['*:*:read'] },
  { name: 'careportal', permissions: ['api:treatments:create'] }, { name: 'devicestatus-upload', permissions: ['api:devicestatus:create'] }, { name: 'activity', permissions: ['api:activity:create'] },
];
const colecoes = ['entries', 'treatments', 'devicestatus', 'profile', 'food'];
export const PERMISSOES = [
  'admin:api:permissions:read', ...['create', 'delete', 'list', 'update'].map((x) => 'admin:api:roles:' + x), ...['create', 'delete', 'read', 'update'].map((x) => 'admin:api:subjects:' + x),
  'api:*:read', ...colecoes.flatMap((c) => ['create', 'delete', 'read', 'update'].map((x) => `api:${c}:${x}`)), 'api:pebble,entries:read', 'api:status:read',
].sort();
export const arvore = () => { const t = shiroTrie.new(); t.add(PERMISSOES); return t; };

// permissoes: uma lista por papel. Basta um papel permitir.
export const pode = (permissoes, qual) => permissoes.some((lista) => { const t = shiroTrie.new(); t.add(lista); return t.check(qual); });
export const TUDO = [['*']];
export const resumoDoAcesso = (p) => ({ read: pode(p, 'api:*:read'), write: pode(p, 'api:*:create,update,delete'), write_treatment: pode(p, 'api:treatments:create,update,delete') });
export const permissoesFixas = (nomes) => { const l = nomes.map((n) => PAPEIS.find((p) => p.name === n)); return l.every(Boolean) ? l.map((p) => p.permissions) : null; };

// ---------- Ficha temporária (JWT, 8 h), assinada com uma chave derivada da senha ----------
const te = new TextEncoder(), b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const deB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const chave = (certa) => crypto.subtle.importKey('raw', te.encode('ficha:' + certa), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
export async function assinar(certa, accessToken) {
  const iat = Math.floor(Date.now() / 1000), exp = iat + 8 * 3600, corpo = b64(te.encode('{"alg":"HS256","typ":"JWT"}')) + '.' + b64(te.encode(JSON.stringify({ accessToken, iat, exp })));
  return { token: corpo + '.' + b64(await crypto.subtle.sign('HMAC', await chave(certa), te.encode(corpo))), iat, exp };
}
async function conferir(certa, jwt) {
  try {
    const i = jwt.lastIndexOf('.'); if (!(await crypto.subtle.verify('HMAC', await chave(certa), deB64(jwt.slice(i + 1)), te.encode(jwt.slice(0, i))))) return null;
    const d = JSON.parse(new TextDecoder().decode(deB64(jwt.split('.')[1]))); return d.exp * 1000 > Date.now() ? d.accessToken : null;
  } catch { return null; }
}

// Descobre o que foi mandado: a senha, um token (inteiro ou só o SHA-1 dele, como faz o xDrip) ou uma ficha temporária.
// Volta { admin }, { token }, { errado } ou {} quando nada foi mandado.
export async function identificar(certa, { segredo, token }) {
  if (segredo && (iguais(segredo.toLowerCase(), certa) || iguais(await sha1(segredo), certa))) return { admin: true };
  for (const x of [token, segredo]) {
    if (!x) continue;
    if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(x)) { const a = await conferir(certa, x); if (a) return { token: a }; } else if (/^[a-z0-9_]{0,10}-[0-9a-f]{16}$/.test(x) || /^[0-9a-f]{40}$/i.test(x)) return { token: x.toLowerCase() };
  }
  return segredo || token ? { errado: true } : {};
}

// O token de cada pessoa sai da senha e do número dela: trocar a senha invalida todos, como no Nightscout.
export async function comToken(certa, pessoa) {
  const digest = await sha1(certa + pessoa._id), accessToken = pessoa.name.toLowerCase().replace(/\W/g, '').slice(0, 10) + '-' + digest.slice(0, 16);
  return { ...pessoa, accessToken, resumo: await sha1(accessToken) };
}
