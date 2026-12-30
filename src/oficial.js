// Ajustes que a página oficial do Nightscout espera receber em /api/v1/status.json.
const PADRAO = {
  timeFormat: 24, dayStart: 7, dayEnd: 21, nightMode: false, editMode: true, showRawbg: 'never', theme: 'colors', language: 'br', scaleY: 'log', focusHours: 3, heartbeat: 60, baseURL: '',
  alarmUrgentHigh: true, alarmUrgentHighMins: [30, 60, 90, 120], alarmHigh: true, alarmHighMins: [30, 60, 90, 120], alarmLow: true, alarmLowMins: [15, 30, 45, 60], alarmUrgentLow: true, alarmUrgentLowMins: [15, 30, 45],
  alarmUrgentMins: [30, 60, 90, 120], alarmWarnMins: [30, 60, 90, 120], alarmTimeagoWarn: true, alarmTimeagoWarnMins: 15, alarmTimeagoUrgent: true, alarmTimeagoUrgentMins: 30, alarmPumpBatteryLow: false, alarmTypes: ['simple'],
  showForecast: '', showClockDelta: true, showClockLastTime: true, adminNotifiesEnabled: false, authenticationPromptOnLoad: false, DEFAULT_FEATURES: [],
};
const RECURSOS = ['careportal', 'bgnow', 'delta', 'direction', 'timeago', 'devicestatus', 'upbat', 'errorcodes', 'profile', 'bolus', 'dbsize', 'simplealarms'];

export const limitesDe = ({ baixa = 70, alta = 180 } = {}) => ({ bgHigh: Math.max(250, alta + 1), bgTargetTop: alta, bgTargetBottom: baixa, bgLow: Math.min(54, baixa - 1) });

export function status(env, { config = {}, temPerfil = false, trocas = [] } = {}, versao) {
  const agora = new Date();
  // Insulina e carboidrato ativos dependem do perfil. Sem perfil salvo, ficam desligados: nada de conta com valor inventado.
  // O tempo de cada troca (cateter, sensor, insulina, bateria) só aparece para quem anota essa troca.
  const extra = [...(temPerfil ? ['basal', 'iob', 'cob'] : []), ...trocas];
  return {
    status: 'ok', name: 'nightscout', version: '15.0.9', versionNum: 150009, servidor: `nuvem-tnd ${versao}`,
    serverTime: agora.toISOString(), serverTimeEpoch: agora.getTime(), apiEnabled: true, careportalEnabled: true, boluscalcEnabled: false, head: '',
    settings: {
      ...PADRAO, units: env.UNIDADE || 'mg/dl', customTitle: config.nome || 'Nightscout', authDefaultRoles: env.LEITURA_PUBLICA === 'sim' ? 'readable' : 'denied',
      thresholds: limitesDe(config), enable: [...RECURSOS, ...extra], showPlugins: ['careportal', 'dbsize', 'delta', 'direction', 'upbat', ...extra].join(' '),
    },
    extendedSettings: { devicestatus: { advanced: true }, dbsize: { max: 1024 }, basal: { render: 'default' } },
    authorized: null, runtimeState: 'loaded',
  };
}
