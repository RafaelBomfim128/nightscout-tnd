// Ajustes que a página oficial do Nightscout espera receber em /api/v1/status.json.
// Quem interpreta as variáveis é o próprio lib/settings.js do Nightscout: valem os mesmos nomes do Fly.io (BG_HIGH, ENABLE, SHOW_PLUGINS...).
import criarAjustes from './nightscout/settings.js';
import { NIGHTSCOUT } from './nightscout/versao.js';

// Padrão recomendado pelo projeto. Para mudar, crie a variável com o mesmo nome na Cloudflare (Workers › Settings › Variables).
// Ficam de fora do ENABLE: pushover, maker e alexa, que dependem de um servidor ligado o tempo todo.
const PADRAO = {
  ALARM_TYPES: 'simple', ALARM_TIMEAGO_WARN: 'on', ALARM_TIMEAGO_WARN_MINS: '15', ALARM_TIMEAGO_URGENT: 'on', ALARM_TIMEAGO_URGENT_MINS: '30', ALARM_LOW: 'on', ALARM_HIGH: 'on', ALARM_URGENT_LOW: 'on', ALARM_URGENT_HIGH: 'on',
  BG_HIGH: '280', BG_LOW: '60', BG_TARGET_BOTTOM: '70', BG_TARGET_TOP: '180', AUTH_DEFAULT_ROLES: 'denied', DISPLAY_UNITS: 'mg/dl', NIGHT_MODE: 'off', THEME: 'colors', TIME_FORMAT: '24', LANGUAGE: 'br', CUSTOM_TITLE: 'Nightscout',
  BOLUS_RENDER_OVER: '1', BASAL_RENDER: 'none', DBSIZE_MAX: '1024', ADMIN_NOTIFIES_ENABLED: 'off', SHOW_CLOCK_DELTA: 'on', SHOW_CLOCK_LAST_TIME: 'on',
  ENABLE: 'careportal basal dbsize rawbg iob cob bwp cage iage sage boluscalc loop pump profile food openaps bage override speech cors', SHOW_PLUGINS: 'careportal dbsize',
};
const SEGREDOS = /SECRET|PASSWORD|TOKEN|KEY|MONGO|STORAGE_URI/i;
// Só os complementos que a página usa recebem os ajustes extras (igual ao extendedClientSettings do oficial).
const DA_PAGINA = ['bgnow', 'rawbg', 'direction', 'timeago', 'upbat', 'ar2', 'errorcodes', 'iob', 'cob', 'careportal', 'pump', 'openaps', 'xdripjs', 'loop', 'override', 'bwp', 'cage', 'sage', 'iage', 'bage', 'basal', 'bolus', 'boluscalc', 'profile', 'speech', 'dbsize'];

function variaveis(env) {
  const v = { ...PADRAO, ...(env.UNIDADE ? { DISPLAY_UNITS: env.UNIDADE } : {}), ...(env.LEITURA_PUBLICA === 'sim' ? { AUTH_DEFAULT_ROLES: 'readable' } : {}) };
  for (const [k, x] of Object.entries(env)) if (typeof x === 'string' && x.trim() && /^[A-Z][A-Z0-9_]*$/.test(k) && !SEGREDOS.test(k)) v[k] = x.trim();
  v.DISPLAY_UNITS = /mmol/i.test(v.DISPLAY_UNITS) ? 'mmol' : 'mg/dl';
  return v;
}

const feitos = new Map(); // o mesmo env e a mesma config dão sempre o mesmo resultado
export function ajustes(env, config = {}) {
  const v = variaveis(env);
  if (config.nome) v.CUSTOM_TITLE = config.nome;
  if (config.salva) { v.BG_TARGET_BOTTOM = String(config.baixa); v.BG_TARGET_TOP = String(config.alta); }
  const marca = JSON.stringify(v); if (feitos.has(marca)) return feitos.get(marca);
  const s = criarAjustes(), calado = console.warn, c2 = console.info; console.warn = console.info = () => {}; // ele avisa no log quando acerta um limite
  try { s.eachSettingAsEnv((nome) => v[nome === 'UNITS' ? 'DISPLAY_UNITS' : nome]); } finally { console.warn = calado; console.info = c2; }
  const extra = { devicestatus: { advanced: true, days: 1 } };
  for (const p of DA_PAGINA) for (const [k, x] of Object.entries(v)) {
    if (!s.enable.includes(p) || !k.startsWith(p.toUpperCase() + '_')) continue;
    const nome = k.slice(p.length + 1).toLowerCase().replace(/_(\w)/g, (_, l) => l.toUpperCase());
    (extra[p] ??= {})[nome] = !Number.isNaN(Number(x)) ? Number(x) : /^(on|true)$/i.test(x) ? true : /^(off|false)$/i.test(x) ? false : x;
  }
  if (feitos.size > 4) feitos.clear();
  const r = { settings: s.filteredSettings(s), extra }; feitos.set(marca, r); return r;
}
export const limitesDe = (env, config) => ajustes(env, config).settings.thresholds;
export const papeisPadrao = (env) => String(ajustes(env).settings.authDefaultRoles ?? '').split(/[ ,:]+/).filter(Boolean);
// Limites da nossa página antes de alguém salvar os ajustes nela
export function configInicial(env) { const { settings: s } = ajustes(env), t = s.thresholds; return { nome: s.customTitle === 'Nightscout' ? '' : s.customTitle, baixa: t.bgTargetBottom, alta: t.bgTargetTop }; }

export function status(env, config, versao, authorized = null) {
  const agora = new Date(), { settings, extra } = ajustes(env, config), [a, b, c] = NIGHTSCOUT.split('.').map(Number);
  return {
    status: 'ok', name: 'nightscout', version: NIGHTSCOUT, versionNum: a * 10000 + b * 100 + c, servidor: `nuvem-tnd ${versao}`,
    serverTime: agora.toISOString(), serverTimeEpoch: agora.getTime(), apiEnabled: true, careportalEnabled: settings.enable.includes('careportal'), boluscalcEnabled: settings.enable.includes('boluscalc'), head: '',
    settings, extendedSettings: extra, authorized, runtimeState: 'loaded',
  };
}
