import { barraPartida, classe, colunas, criar, daLinha, descrever, graficoAgora, graficoDia, graficoPadrao, hora, legenda, mapaSemana, num, tituloDaAba } from '/graficos.js';
import { comparavel, frases, tempo } from '/resumo.js';

const $ = (id) => document.getElementById(id);
const NOMES = { gravacoes: 'Gravações', leituras: 'Leituras', pedidos: 'Pedidos' };
const GIRO = { DoubleUp: 0, SingleUp: 0, FortyFiveUp: 45, Flat: 90, FortyFiveDown: 135, SingleDown: 180, DoubleDown: 180 };
const FALA = { DoubleUp: 'subindo muito rápido', SingleUp: 'subindo rápido', FortyFiveUp: 'subindo', Flat: 'estável', FortyFiveDown: 'descendo', SingleDown: 'descendo rápido', DoubleDown: 'descendo muito rápido' };
const CHAVE = 'nuvem-senha', MIN = 60_000, DIA = 86_400_000;
const proximaVolta = () => (Math.floor(Date.now() / DIA) + 1) * DIA;
const guardado = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* navegador sem memória */ } return null; };

// Quem recebeu um link com ?token= entra com ele no lugar da senha. O endereço fica limpo depois.
const doLink = new URLSearchParams(location.search).get('token');
// Se este navegador já tem uma senha guardada, o link vale só nesta aba: quem administra não perde a dela.
const daAba = (v) => { try { if (v) sessionStorage.setItem(CHAVE, v); return sessionStorage.getItem(CHAVE); } catch { return v; } };
if (doLink) { if (guardado(CHAVE) && guardado(CHAVE) !== doLink) daAba(doLink); else guardado(CHAVE, doLink); history.replaceState(null, '', location.pathname + location.hash); }
let senha = doLink || daAba() || guardado(CHAVE), dados = null, ws = null, tentativas = 0, voltaEm = 0, tela = 'agora';
let horas = +guardado('nuvem-horas') || 6, periodo = +guardado('nuvem-periodo') || 14;
const relatorios = new Map(); // período -> { em, r }; evita gastar cota ao trocar de aba

class Falha extends Error { constructor(tipo, extra = {}) { super(tipo); this.tipo = tipo; Object.assign(this, extra); } }
async function sha1(t) { return [...new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(t)))].map((x) => x.toString(16).padStart(2, '0')).join(''); }

// Separa os motivos: cota estourada nunca vira "senha incorreta".
async function chamar(caminho, { corpo, method = corpo ? 'POST' : 'GET' } = {}, chave = senha) {
  let r, texto;
  try { r = await fetch(caminho, { cache: 'no-store', method, headers: { 'api-secret': chave, accept: 'application/json', 'content-type': 'application/json' }, ...(corpo ? { body: JSON.stringify(corpo) } : {}) }); texto = await r.text(); }
  catch { throw new Falha('internet'); }
  let j = null; try { j = JSON.parse(texto); } catch { /* página de erro da própria Cloudflare */ }
  if (j?.error?.code === 'storage_quota_exceeded') throw new Falha('cota', { voltaEm: j.error.voltaEm });
  if (r.status === 429 || (!j && /1027|error code: 10\d\d|exceeded/i.test(texto))) throw new Falha('cota');
  if (r.status === 401) throw new Falha('senha');
  if (!r.ok || !j) throw new Falha('servidor', { mensagem: j?.message });
  return j;
}

const mostrar = (qual) => { for (const id of ['carregando', 'aviso', 'entrar', 'painel']) $(id).hidden = id !== qual; $('menu').hidden = $('vivo').hidden = qual !== 'painel'; if (qual !== 'painel') document.title = 'Meu Nightscout'; }; // sem painel, o título não pode ficar com um valor antigo

async function avisar(falha) {
  let titulo, texto, itens = []; voltaEm = 0;
  if (falha.tipo === 'cota') {
    voltaEm = falha.voltaEm || proximaVolta();
    titulo = 'O limite gratuito de hoje acabou'; texto = `Seu Nightscout volta sozinho às ${hora(voltaEm)}. Você não precisa mexer em nada.`;
    let certa = false; try { certa = (await chamar('/api/v1/verifyauth')).message?.isAdmin === true; } catch { /* sem resposta: não afirma */ }
    itens = [certa ? 'Sua senha está certa. O problema não é ela.' : 'Não troque a senha por causa deste aviso.', 'As glicemias já guardadas não foram apagadas.', 'Enquanto isso, veja a glicemia no celular que está com o sensor.', 'Quem acompanha pelo Nightscout não recebe leituras novas até lá. Avise essas pessoas.', 'Se acontecer mais de uma vez, mande uma foto desta tela no grupo.'];
  } else if (falha.tipo === 'internet') { titulo = 'Sem conexão'; texto = 'Não consegui falar com o seu Nightscout. Confira a internet deste aparelho e tente de novo.'; }
  else { titulo = 'O Nightscout não respondeu'; texto = falha.mensagem || 'Tente de novo em alguns minutos. Se continuar, avise no grupo.'; }
  $('aviso-titulo').textContent = titulo; $('aviso-texto').textContent = texto;
  $('aviso-lista').replaceChildren(...itens.map((t) => criar('li', { textContent: t })));
  mostrar('aviso'); relogio();
}
const comoFalha = (f) => (f instanceof Falha ? f : (console.error(f), new Falha('servidor')));

function relogio() {
  $('aviso-falta').hidden = !voltaEm;
  if (voltaEm) {
    const m = Math.max(0, Math.ceil((voltaEm - Date.now()) / MIN));
    $('aviso-falta').textContent = m >= 60 ? `Faltam ${Math.floor(m / 60)} h ${m % 60} min` : `Faltam ${m} min`;
    if (m === 0) { voltaEm = 0; abrir(); }
  }
  if (dados && !$('painel').hidden) heroi();
}
setInterval(relogio, 20_000);

async function abrir() {
  if (!senha) { mostrar('entrar'); return; }
  try { dados = await chamar('/api/nuvem/painel'); mostrar('painel'); tudo(); navegar(); conectar(); }
  catch (f) {
    if (f.tipo === 'senha') { esquecer(); $('erro-senha').textContent = 'A senha mudou ou está incorreta. Digite de novo.'; mostrar('entrar'); } else await avisar(comoFalha(f));
  }
}
function esquecer() {
  senha = null; dados = null; relatorios.clear(); const w = ws; ws = null; w?.close();
  if (daAba()) sessionStorage.removeItem(CHAVE); else { guardado(CHAVE, null); guardado('apisecrethash', null); } $('senha-app').value = ''; $('app-pronto').hidden = true; }

// ---------- Ao vivo ----------
function vivo(sim) { $('vivo').className = 'vivo' + (sim ? ' sim' : ''); $('vivo').textContent = sim ? 'Ao vivo' : 'Reconectando'; }
function conectar() {
  if (ws && ws.readyState <= 1) return;
  const meu = ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/nuvem/ao-vivo');
  meu.onopen = () => meu.send(JSON.stringify({ senha }));
  meu.onmessage = (e) => {
    if (e.data === 'pong' || !dados) return;
    const m = JSON.parse(e.data);
    if (m.tipo === 'conectado') { tentativas = 0; vivo(true); }
    if (m.cota) dados.cota = m.cota;
    if (m.tipo === 'glicemias') {
      const por = new Map([...dados.glicemias, ...m.itens].map((g) => [g[0], g]));
      dados.glicemias = [...por.values()].filter((g) => g[0] > Date.now() - DIA).sort((a, b) => a[0] - b[0]);
    }
    if (m.tipo === 'status') { const s = m.itens.find((x) => x.uploaderBattery !== undefined || x.uploader?.battery !== undefined); if (s) dados.bateria = s.uploaderBattery ?? s.uploader.battery; }
    if (m.tipo === 'perfil') return;
    if (m.tipo === 'tratamentos' || m.tipo === 'config') { relatorios.clear(); abrir(); } else tudo();
  };
  meu.onclose = (e) => {
    if (ws !== meu) return;
    ws = null; vivo(false);
    if (!senha) return;
    if (e.code === 4001) { if (tentativas++ < 2) abrir(); return; } // token apagado ou senha trocada: a tela de entrada explica
    // Espera cada vez mais, para uma falha não gastar a cota de pedidos.
    setTimeout(() => { if (senha && !ws && !document.hidden && !voltaEm) abrir(); }, Math.min(15, 2 ** tentativas++) * MIN);
  };
}
setInterval(() => { if (ws?.readyState === 1) ws.send('ping'); }, 50_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && senha && !ws && !voltaEm) { tentativas = 0; abrir(); } });

// ---------- Navegação ----------
function navegar() {
  const pedida = location.hash.slice(1), nova = ['agora', 'relatorios', 'anotacoes', 'mais'].includes(pedida) ? pedida : 'agora', mudou = nova !== tela;
  tela = nova;
  for (const t of document.querySelectorAll('.tela')) t.hidden = t.id !== 'tela-' + tela;
  for (const a of $('menu').children) if (a.hash === '#' + tela) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  if (mudou) scrollTo(0, 0);
  if (!dados) return;
  if (tela === 'agora') desenharAgora(); if (tela === 'relatorios') relatorio(); if (tela === 'anotacoes') anotacoes();
}
addEventListener('hashchange', navegar);
let larg = innerWidth; addEventListener('resize', () => { if (innerWidth !== larg && dados) { larg = innerWidth; if (tela === 'agora') desenharAgora(); if (tela === 'relatorios') relatorio(); } });

function abas(id, atual, mudar) {
  const marcar = (v) => { for (const b of $(id).children) b.setAttribute('aria-pressed', +b.dataset.v === v); };
  marcar(atual); $(id).addEventListener('click', (e) => { const v = +e.target.dataset?.v; if (v) { marcar(v); mudar(v); } });
}
abas('horas', horas, (v) => { horas = v; guardado('nuvem-horas', v); desenharAgora(); });
abas('periodo', periodo, (v) => { periodo = v; guardado('nuvem-periodo', v); relatorio(); });

// ---------- Aparência ----------
function pintarTema() {
  $('tema').setAttribute('aria-label', tema.escuro ? 'Usar modo claro' : 'Usar modo escuro'); $('tema').querySelector('use').setAttribute('href', tema.escuro ? '#i-sol' : '#i-lua');
  for (const b of $('aparencia').children) b.setAttribute('aria-pressed', b.dataset.v === tema.escolha);
}
addEventListener('tema', pintarTema); pintarTema();
$('tema').addEventListener('click', () => tema.mudar(tema.escuro ? 'claro' : 'escuro'));
$('aparencia').addEventListener('click', (e) => { if (e.target.dataset?.v) tema.mudar(e.target.dataset.v); });

// ---------- Tela Agora ----------
function tudo() {
  $('nome').textContent = dados.config.nome || 'Meu Nightscout';
  const { anotar = true, ajustar = true } = dados.pode ?? {}; $('anotar').hidden = !anotar; $('ajustes').hidden = $('ligar-app').hidden = !ajustar;
  heroi(); cota(); ajustes(); versaoNova(); if (tela === 'agora') desenharAgora();
}
function heroi() {
  const g = dados.glicemias, a = g.at(-1), f = dados.config, h = $('heroi');
  $('bateria').textContent = dados.bateria != null ? `${dados.bateria}%` : 'Sem dado';
  if (!a) { h.className = 'heroi velha vazia'; $('estado').textContent = 'Sem leituras em 24 horas'; $('valor').textContent = '--'; $('seta').hidden = true; $('idade').textContent = 'Nenhuma'; $('mudanca').textContent = 'Sem dado'; document.title = 'Meu Nightscout'; return; }
  const min = Math.max(0, Math.round((Date.now() - a[0]) / MIN)), velha = min > 15, c = classe(a[1], f);
  const antes = g.findLast((x) => a[0] - x[0] >= 4.5 * MIN && a[0] - x[0] < 16 * MIN), dif = antes ? Math.round((a[1] - antes[1]) / ((a[0] - antes[0]) / (5 * MIN))) : null;
  h.className = 'heroi ' + (velha ? 'velha' : c);
  $('estado').textContent = velha ? 'Leitura antiga' : { baixa: 'Baixa', alvo: 'Na faixa', alta: 'Alta' }[c] + (FALA[a[2]] ? `, ${FALA[a[2]]}` : '');
  $('valor').textContent = a[1];
  const giro = GIRO[a[2]], s = $('seta'); s.hidden = giro === undefined || velha;
  if (giro !== undefined && s.dataset.d !== a[2]) {
    s.dataset.d = a[2]; const uma = () => { const v = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#i-seta'); v.setAttribute('viewBox', '0 0 24 24'); v.setAttribute('aria-hidden', 'true'); v.append(u); return v; };
    s.replaceChildren(uma(), ...(a[2].startsWith('Double') ? [uma()] : [])); for (const v of s.children) v.style.transform = `rotate(${giro}deg)`;
  }
  $('idade').textContent = velha ? `às ${hora(a[0])}` : min < 1 ? 'agora' : `há ${min} min`;
  $('mudanca').textContent = dif === null ? 'Sem dado' : `${dif > 0 ? '+' : ''}${dif}`;
  document.title = velha ? 'Sem leitura nova' : tituloDaAba(a[1], dif, a[2]);
}
const balde = (rotulo, valor, extra) => criar('div', { class: 'balde' }, criar('span', { textContent: rotulo }), criar('strong', { textContent: valor }), extra && ' ', extra && criar('small', { textContent: extra }));

function desenharAgora() {
  const f = dados.config, g = dados.glicemias;
  graficoAgora($('g-agora'), { glicemias: g, tratamentos: dados.tratamentos, horas, faixa: f });
  $('l-agora').replaceChildren(...legenda(), ...(dados.tratamentos.some((t) => t.carbs || t.insulin) ? [criar('span', { vars: { '--c': 'var(--brand)' }, textContent: 'C carboidrato, I insulina, + os dois' })] : []));
  if (!g.length) { $('resumo-dia').replaceChildren(criar('p', { class: 'nota', textContent: 'O resumo aparece quando as leituras chegarem.' })); return; }
  const n = { baixa: 0, alvo: 0, alta: 0 }; let soma = 0, me = Infinity, ma = 0;
  for (const [, v] of g) { n[classe(v, f)]++; soma += v; me = Math.min(me, v); ma = Math.max(ma, v); }
  const p = Object.fromEntries(Object.entries(n).map(([k, v]) => [k, (100 * v) / g.length]));
  $('resumo-dia').replaceChildren(barraPartida(p), criar('div', { class: 'baldes' }, balde('Tempo na faixa', `${Math.round(p.alvo)}%`), balde('Média', num(soma / g.length, 0), 'mg/dL'), balde('Menor', me, 'mg/dL'), balde('Maior', ma, 'mg/dL')));
}

// ---------- Relatórios ----------
const curta = (s) => s.slice(8) + '/' + s.slice(5, 7), pct = (n) => num(n) + '%', nota = (s) => criar('p', { class: 'nota', textContent: s });
const semana = (s, tamanho) => new Date(s + 'T12:00').toLocaleDateString('pt-BR', { weekday: tamanho }).replace('.', '');
let aberto = null; // relatório que está na tela
async function relatorio() {
  const qual = typeof periodo === 'number' ? `dias=${periodo}` : `de=${periodo.de}&ate=${periodo.ate}`, salvo = relatorios.get(qual); let r = salvo && Date.now() - salvo.em < 10 * MIN ? salvo.r : null;
  marcada = qual;
  if (!r) {
    $('rel-msg').hidden = false; $('rel-msg').textContent = 'Montando o relatório…';
    try { r = await chamar(`/api/nuvem/relatorio?${qual}&fuso=${-new Date().getTimezoneOffset()}`); relatorios.set(qual, { em: Date.now(), r }); }
    catch (f) { const x = comoFalha(f); if (x.tipo === 'cota') await avisar(x); else $('rel-msg').textContent = x.mensagem || 'Não consegui montar o relatório. Tente de novo em instantes.'; return; }
    if (qual !== marcada || tela !== 'relatorios') return;
  }
  const vazio = !r.total, data = (ms) => new Date(ms).toLocaleDateString('pt-BR'); $('rel-msg').hidden = !vazio; $('imprimir').hidden = vazio; aberto = r;
  $('rel-periodo').textContent = data(r.de) === data(r.ate) ? data(r.de) : `${data(r.de)} a ${data(r.ate)}`;
  if (vazio) { $('rel-msg').textContent = 'Não há leituras neste período. Quando o sensor enviar dados, o relatório aparece aqui.'; $('relatorio').replaceChildren(); desenhos = null; return; }
  const t = r.total, f = r.faixa, varios = r.dias.length > 1, cartao = (titulo, classeExtra, ...x) => criar('section', { class: 'cartao ' + classeExtra }, criar('h2', { textContent: titulo }), ...x);
  $('cabeca-pdf').textContent = `${dados.config.nome ? dados.config.nome + '. ' : ''}Período: ${data(r.de)} a ${data(r.ate)}. Faixa usada: ${f.baixa} a ${f.alta} mg/dL.`;
  const muitoBaixo = Math.min(54, f.baixa), muitoAlto = Math.max(250, f.alta);
  const linhas = [['alta', `Muito alta (mais de ${muitoAlto})`, t.muitoAlto], ['alta', `Alta (${f.alta + 1} a ${muitoAlto})`, t.alto], ['alvo', `Na faixa (${f.baixa} a ${f.alta})`, t.alvo], ['baixa', `Baixa (${muitoBaixo} a ${f.baixa - 1})`, t.baixo], ['baixa', `Muito baixa (menos de ${muitoBaixo})`, t.muitoBaixo]];
  const gPadrao = criar('div', { class: 'grafico' }), gDias = criar('div', { class: 'grafico' }), gHoras = criar('div', { class: 'grafico' }), minis = criar('div', { class: 'minis' }), leg = () => criar('p', { class: 'legenda' }, ...legenda()), cresc = r.dias.toReversed();
  const mais = criar('button', { type: 'button', class: 'leve cheio', hidden: r.dias.length <= 14, textContent: `Mostrar mais ${r.dias.length - 14} dias` }); let quantos = 14;
  mais.addEventListener('click', () => { quantos = Infinity; mais.hidden = true; curvas(false); });
  // Na tela, o dia mais recente vem primeiro. No papel, vai do mais antigo ao mais novo, como os médicos leem.
  const curvas = (papel) => {
    const l = r.dias.slice(0, papel ? 14 : quantos), caixas = (papel ? l.toReversed() : l).map((d) => {
      const g = criar('div', { class: 'grafico' }), b = criar('button', { type: 'button', class: 'mini', 'aria-label': `Abrir ${semana(d.data, 'long')}, ${curta(d.data)}: ${Math.round(d.alvo)}% na faixa` }, criar('span', {}, criar('b', { textContent: curta(d.data) + ' ' }, criar('span', { textContent: semana(d.data, 'short') })), criar('b', { textContent: Math.round(d.alvo) + '%' })), g);
      if (papel) { g.dataset.largura = 84; g.dataset.altura = 50; } b.addEventListener('click', () => abrirDia(r.dias.indexOf(d))); return [b, g, d];
    });
    minis.replaceChildren(...caixas.map((x) => x[0])); for (const [, g, d] of caixas) { g.dataset.largura ??= g.clientWidth || 130; graficoDia(g, d, r.passo, f, false); }
  };
  const lado = (cab, classeExtra, ...corpo) => criar('table', { class: 'comparar ' + classeExtra }, criar('thead', {}, criar('tr', {}, ...cab.map((c) => (c ? criar('th', { scope: 'col', textContent: c }) : criar('td'))))), criar('tbody', {}, ...corpo.map(([n, ...v]) => criar('tr', {}, criar('th', { scope: 'row', textContent: n }), ...v.map((x) => criar('td', { textContent: x }))))));
  const a = r.anterior, ep = r.episodios, { baixas: bx, altas: at } = ep, dura = (x, k) => (x.n ? tempo(x[k]) : '-'), antes = r.periodo === 1 ? 'o dia anterior' : `os ${r.periodo} dias anteriores`;
  $('relatorio').replaceChildren(...[
    cartao('Em poucas palavras', 'largo', criar('ul', { class: 'frases' }, ...frases(r).map((s) => criar('li', { textContent: s }))), !comparavel(r) && nota('A comparação com o período anterior aparece quando houver leituras em pelo menos 70% dos dois períodos.')),
    cartao('Tempo na faixa', '', barraPartida(daLinha(t)), criar('ul', { class: 'faixas' }, ...linhas.map(([k, s, v]) => criar('li', { class: k === 'alvo' ? 'foco' : '', vars: { '--c': `var(--${k})` } }, criar('span', { textContent: s }), criar('strong', { textContent: pct(v) })))), nota(`Na faixa estreita, de 70 a 140: ${pct(t.estreita)}.`)),
    cartao('Resumo do período', '', criar('div', { class: 'baldes', vars: { 'margin-top': '.8rem' } }, balde('Média', t.media, 'mg/dL'), balde('Glicada estimada (GMI)', pct(t.gmi)), balde('Variação (CV)', pct(t.variacao)), balde('Desvio padrão', t.desvio, 'mg/dL'), balde('Menor e maior', `${t.min} e ${t.max}`), balde('Tempo com leituras', `${t.comDados}%`)), nota('A glicada estimada vem só do sensor e não substitui o exame de sangue.')),
    comparavel(r) && cartao('Comparação', 'p2', nota(`Antes: ${antes}.`), lado(['', 'Antes', 'Período'], '', ['Na faixa', pct(a.alvo), pct(t.alvo)], ['Alta', pct(a.alto + a.muitoAlto), pct(t.alto + t.muitoAlto)], ['Baixa', pct(a.baixo + a.muitoBaixo), pct(t.baixo + t.muitoBaixo)], ['Média (mg/dL)', a.media, t.media], ['Variação (CV)', pct(a.variacao), pct(t.variacao)], ['Glicada estimada', pct(a.gmi), pct(t.gmi)])),
    cartao('Baixas e altas', comparavel(r) ? 'p2' : 'largo p2', nota(`Baixa: menos de ${f.baixa}. Alta: mais de ${f.alta}. Só conta quando dura 15 minutos ou mais, no horário em que começou.`), lado(['', 'Baixas', 'Altas'], 'igual', ['Quantas', bx.n, at.n], ['Duração média', dura(bx, 'media'), dura(at, 'media')], ['A mais longa', dura(bx, 'maior'), dura(at, 'maior')], ...['De madrugada', 'De manhã', 'À tarde', 'À noite'].map((s, i) => [s, bx.partes[i], at.partes[i]]))),
    r.dias.length > 2 && cartao('Padrão do dia', 'largo', nota('Junta todos os dias do período em um só, para mostrar em que horários a glicemia costuma subir ou descer.'), gPadrao, criar('p', { class: 'legenda' }, criar('span', { vars: { '--c': 'var(--brand)' }, textContent: 'Linha: valor do meio' }), criar('span', { vars: { '--c': 'color-mix(in srgb, var(--brand) 42%, var(--card))' }, textContent: 'Escuro: metade das leituras' }), criar('span', { vars: { '--c': 'color-mix(in srgb, var(--brand) 18%, var(--card))' }, textContent: 'Claro: 9 de cada 10' }))),
    cartao('Curva de cada dia', 'largo', criar('p', { class: 'nota' }, 'A porcentagem é o tempo na faixa.', criar('span', { class: 'na-tela', textContent: ' Toque em um dia para ver os detalhes.' })), minis, mais),
    varios && cartao('Dia a dia', r.dias.length > 31 ? 'largo p3' : 'p3', gDias, leg()),
    cartao('Hora a hora', !varios || r.dias.length > 31 ? 'largo p3' : 'p3', gHoras, leg()),
    r.periodo >= 7 && cartao('Mapa da semana', 'largo p3', criar('p', { class: 'nota' }, 'Média de cada hora, por dia da semana.', criar('span', { class: 'so-celular', textContent: ' Arraste para o lado para ver o dia todo.' })), criar('div', { class: 'rolar', tabIndex: 0 }, mapaSemana(r.mapa, f)), leg()),
    cartao('Tabela dos dias', 'largo quebra p3', criar('div', { class: 'rolar', tabIndex: 0 }, tabela(r.dias))),
  ].filter(Boolean));
  desenhos = (papel = false) => {
    if (r.dias.length > 2) graficoPadrao(gPadrao, r.curva, f);
    curvas(papel);
    if (varios) colunas(gDias, cresc.map((d) => ({ curto: curta(d.data), nome: curta(d.data), p: daLinha(d) })), 'Tempo na faixa em cada dia');
    colunas(gHoras, r.faixasPorHora.map((x, h) => ({ curto: `${h}h`, nome: `${h}h às ${h + 1}h`, p: x && daLinha({ muitoBaixo: x[0], baixo: x[1], alvo: x[2], alto: x[3], muitoAlto: x[4] }) })), 'Tempo na faixa em cada hora do dia');
  };
  desenhos();
}
let marcada = '';

// Um dia aberto, em tela cheia
let qualDia = 0;
function abrirDia(i) {
  const d = aberto?.dias[i]; if (!d) return;
  qualDia = i; $('dia-titulo').textContent = `${semana(d.data, 'long')}, ${curta(d.data)}`; if (!$('dia').open) $('dia').showModal();
  graficoDia($('g-dia'), d, aberto.passo, aberto.faixa, true);
  $('dia-legenda').replaceChildren(...(d.notas.length ? [criar('span', { vars: { '--c': 'var(--brand)' }, textContent: 'C carboidrato, I insulina, + os dois' })] : []));
  $('dia-baldes').replaceChildren(balde('Tempo na faixa', pct(d.alvo)), balde('Média', d.media, 'mg/dL'), balde('Menor e maior', `${d.min} e ${d.max}`), balde('Variação (CV)', pct(d.variacao)), ...(d.carbo || d.insulina ? [balde('Carboidrato anotado', num(d.carbo), 'g'), balde('Insulina anotada', num(d.insulina, 2), 'U')] : []));
  $('dia-antes').disabled = i >= aberto.dias.length - 1; $('dia-depois').disabled = i === 0;
}
$('dia-antes').addEventListener('click', () => abrirDia(qualDia + 1)); $('dia-depois').addEventListener('click', () => abrirDia(qualDia - 1));
$('dia-fechar').addEventListener('click', () => $('dia').close()); $('dia').addEventListener('click', (e) => { if (e.target === $('dia')) $('dia').close(); });

// Datas escolhidas pela pessoa
const diaLocal = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * MIN).toISOString().slice(0, 10);
$('abrir-datas').addEventListener('click', () => {
  const x = $('datas'); x.hidden = !x.hidden; $('abrir-datas').setAttribute('aria-expanded', String(!x.hidden)); if (x.hidden) return;
  x.de.max = x.ate.max = diaLocal(Date.now()); x.de.value ||= diaLocal(aberto?.de ?? Date.now() - 13 * DIA); x.ate.value ||= diaLocal(aberto?.ate ?? Date.now());
});
$('datas').addEventListener('submit', (e) => {
  e.preventDefault(); const { de, ate } = e.target, dias = (Date.parse(ate.value) - Date.parse(de.value)) / DIA + 1, erro = dias < 1 ? 'A primeira data precisa vir antes da última.' : dias > 90 ? 'Escolha no máximo 90 dias.' : '';
  $('datas-msg').textContent = erro; if (erro) return;
  periodo = { de: de.value, ate: ate.value }; for (const b of $('periodo').children) b.setAttribute('aria-pressed', 'false');
  $('datas').hidden = true; $('abrir-datas').setAttribute('aria-expanded', 'false'); relatorio();
});
function tabela(dias) {
  const tem = dias.some((d) => d.carbo || d.insulina), cols = ['Dia', 'Na faixa', 'Alta', 'Baixa', 'Média', 'Menor', 'Maior', 'CV', ...(tem ? ['Carbo (g)', 'Insulina (U)'] : [])];
  return criar('table', {}, criar('thead', {}, criar('tr', {}, ...cols.map((c) => criar('th', { scope: 'col', textContent: c })))), criar('tbody', {}, ...dias.map((d) => { const p = daLinha(d); return criar('tr', {}, ...[d.data.split('-').reverse().slice(0, 2).join('/'), num(p.alvo) + '%', num(p.alta) + '%', num(p.baixa) + '%', d.media, d.min, d.max, num(d.variacao) + '%', ...(tem ? [num(d.carbo), num(d.insulina, 2)] : [])].map((x) => criar('td', { textContent: x }))); })));
}
$('imprimir').addEventListener('click', () => print());
// No papel, os gráficos são redesenhados na largura da folha A4, mesmo a partir do celular.
let desenhos = null;
function paraPapel(sim) {
  if (tela !== 'relatorios' || !desenhos) return;
  for (const g of document.querySelectorAll('#relatorio > .cartao > .grafico')) if (sim) { g.dataset.largura = g.closest('.largo') ? 670 : 325; g.dataset.altura = g.closest('.p3') ? 105 : 160; } else { delete g.dataset.largura; delete g.dataset.altura; }
  desenhos(sim);
}
addEventListener('beforeprint', () => paraPapel(true)); addEventListener('afterprint', () => paraPapel(false));

// ---------- Anotações ----------
const agoraLocal = () => new Date(Date.now() - new Date().getTimezoneOffset() * MIN).toISOString().slice(0, 16);
async function anotacoes() {
  if (!$('anotar').quando.value) $('anotar').quando.value = agoraLocal();
  let l; try { l = await chamar(`/api/v1/treatments.json?count=300&find[created_at][$gte]=${new Date(Date.now() - 7 * DIA).toISOString()}`); }
  catch (f) { const x = comoFalha(f); if (x.tipo === 'cota') await avisar(x); else $('lista-anotacoes').textContent = 'Não consegui carregar as anotações.'; return; }
  if (!l.length) { $('lista-anotacoes').replaceChildren(criar('p', { class: 'nota', textContent: 'Nenhuma anotação ainda. As que vierem do xDrip também aparecem aqui.' })); return; }
  const dias = Map.groupBy ? Map.groupBy(l, (t) => new Date(t.created_at).toDateString()) : l.reduce((m, t) => { const k = new Date(t.created_at).toDateString(); return m.set(k, [...(m.get(k) ?? []), t]); }, new Map());
  $('lista-anotacoes').replaceChildren(...[...dias].flatMap(([k, itens]) => [
    criar('h3', { class: 'data', textContent: k === new Date().toDateString() ? 'Hoje' : new Date(k).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }) }),
    criar('ul', { class: 'lista' }, ...itens.map((t) => {
      if (dados.pode && !dados.pode.apagar) return criar('li', { class: 'anot' }, criar('time', { textContent: hora(Date.parse(t.created_at)) }), criar('span', { textContent: descrever(t) }));
      const b = criar('button', { type: 'button', class: 'leve', 'aria-label': 'Apagar esta anotação', innerHTML: '<svg aria-hidden="true"><use href="#i-lixo"/></svg>' });
      b.addEventListener('click', async () => { if (!confirm(`Apagar "${descrever(t)}"? Não dá para desfazer.`)) return; b.disabled = true; try { await chamar('/api/v1/treatments/' + encodeURIComponent(t._id), { method: 'DELETE' }); await anotacoes(); } catch (f) { b.disabled = false; const x = comoFalha(f); if (x.tipo === 'cota') await avisar(x); else alert('Não consegui apagar. Tente de novo.'); } });
      return criar('li', { class: 'anot' }, criar('time', { textContent: hora(Date.parse(t.created_at)) }), criar('span', { textContent: descrever(t) }), b);
    })),
  ]));
}
$('anotar').addEventListener('submit', async (e) => {
  e.preventDefault();
  const x = e.target, f = new FormData(x), carbs = +f.get('carbs') || undefined, insulin = +f.get('insulin') || undefined, notes = f.get('notes').trim() || undefined, msg = $('anotar-msg'), quando = f.get('quando') ? new Date(f.get('quando')) : new Date();
  if (!carbs && !insulin && !notes) { msg.textContent = 'Preencha carboidrato, insulina ou observação.'; return; }
  if (quando > Date.now() + 5 * MIN) { msg.textContent = 'O horário está no futuro. Confira o campo "Quando".'; return; }
  const eventType = carbs && insulin ? 'Meal Bolus' : carbs ? 'Carb Correction' : insulin ? 'Correction Bolus' : 'Note'; e.submitter.disabled = true; msg.textContent = '';
  try { await chamar('/api/v1/treatments', { corpo: { eventType, carbs, insulin, notes, enteredBy: 'página', created_at: quando.toISOString() } }); x.reset(); x.quando.value = agoraLocal(); msg.textContent = 'Anotação salva.'; await anotacoes(); }
  catch (y) { if (y.tipo === 'cota') await avisar(y); else msg.textContent = 'Não consegui salvar. Tente de novo.'; } finally { e.submitter.disabled = false; }
});

// ---------- Mais ----------
function cota() {
  const { usado, limite, porcento, voltaEm: volta } = dados.cota, a = $('alerta-cota');
  a.hidden = porcento < 70; a.textContent = `Você já usou ${Math.min(100, Math.round(porcento))}% do limite gratuito de hoje. Em 100%, o Nightscout para e volta sozinho às ${hora(volta)}. Feche as páginas abertas que não estiver usando.`;
  $('cota-pct').textContent = `${Math.min(100, Math.round(porcento))}%`;
  $('cota-barras').replaceChildren(...Object.keys(NOMES).map((k) => {
    const p = Math.min(100, (100 * usado[k]) / limite[k]), i = criar('i', { class: p >= 90 ? 'cheio' : p >= 70 ? 'meio' : '' }); i.style.width = p + '%';
    return criar('div', { class: 'barra' }, criar('div', {}, criar('span', { textContent: NOMES[k] }), criar('strong', { textContent: `${num(usado[k])} / ${num(limite[k])}` })), criar('div', { class: 'trilho' }, i));
  }));
  $('cota-nota').textContent = `Volta a zero todo dia às ${hora(volta)}. Contagem aproximada, só deste Nightscout.`;
  const dias = dados.diasAnteriores ?? []; $('dias').hidden = !dias.length;
  $('dias-lista').replaceChildren(...dias.map((d) => criar('li', { textContent: `Até ${new Date(d.fim).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${hora(d.fim)}: ${Math.round(Math.max(...Object.keys(NOMES).map((k) => (100 * d[k]) / limite[k])))}% do limite. ${Object.keys(NOMES).map((k) => `${NOMES[k]} ${num(d[k])}`).join(', ')}.` })));
}
function ajustes() { const x = $('ajustes'); if (x.contains(document.activeElement)) return; x.nome.value = dados.config.nome; x.baixa.value = dados.config.baixa; x.alta.value = dados.config.alta; }
$('ajustes').addEventListener('submit', async (e) => {
  e.preventDefault(); const x = e.target, msg = $('ajustes-msg'); e.submitter.disabled = true; msg.textContent = '';
  try { dados.config = await chamar('/api/nuvem/config', { method: 'PUT', corpo: { nome: x.nome.value, baixa: +x.baixa.value, alta: +x.alta.value } }); relatorios.clear(); tudo(); msg.textContent = 'Ajustes salvos.'; }
  catch (y) { if (y.tipo === 'cota') await avisar(y); else msg.textContent = y.mensagem || 'Não consegui salvar. Tente de novo.'; } finally { e.submitter.disabled = false; }
});
// Uma vez por dia, pergunta ao criador se há versão nova. É um arquivo parado: não gasta cota nem leva dados.
let olhei = false;
async function versaoNova() {
  $('versao').textContent = `Versão ${dados.versao}, com o Nightscout completo ${dados.oficial}.`;
  if (olhei || !/^https:\/\//.test(dados.criador ?? '')) return;
  olhei = true;
  const hoje = new Date().toDateString(); let [dia, nova] = (guardado('nuvem-versao') ?? '|').split('|');
  if (dia !== hoje) { try { nova = String((await (await fetch(dados.criador + '/versao.json')).json()).versao); guardado('nuvem-versao', `${hoje}|${nova}`); } catch { return; } }
  const n = (v) => v.split('.').reduce((s, x) => s * 1000 + (+x || 0), 0);
  const tem = !!nova && n(nova) > n(dados.versao); $('versao-nova').hidden = !tem; $('ir-atualizar').href = dados.criador;
  $('versao').textContent += tem ? ' Há uma mais nova.' : ' É a mais nova.';
}
$('url-site').textContent = location.origin;
$('senha-app').addEventListener('input', async (e) => {
  const v = e.target.value.trim(), certa = v !== '' && (await sha1(v)) === senha;
  if (v !== e.target.value.trim()) return; // já digitou mais uma letra
  $('app-pronto').hidden = !certa; $('app-msg').textContent = v && !certa ? 'Ainda não confere com a senha deste Nightscout.' : '';
  $('url-xdrip').textContent = certa ? `${location.protocol}//${encodeURIComponent(v)}@${location.host}/api/v1/` : '';
});
for (const b of document.querySelectorAll('[data-copiar]')) b.addEventListener('click', async () => { const antes = b.textContent; try { await navigator.clipboard.writeText($(b.dataset.copiar).textContent); b.textContent = 'Copiado'; } catch { b.textContent = 'Segure o dedo no endereço para copiar'; } setTimeout(() => { b.textContent = antes; }, 2500); });

$('entrar').addEventListener('submit', async (e) => {
  e.preventDefault();
  const botao = e.submitter, chave = await sha1($('senha').value.trim()); botao.disabled = true; $('erro-senha').textContent = '';
  try {
    const r = await chamar('/api/v1/verifyauth', {}, chave); // vale a senha ou um token que permite ver
    if (!r.message?.isAdmin && !(r.message?.canRead && r.message.rolefound === 'FOUND')) { $('erro-senha').textContent = 'Senha incorreta. Confira as letras maiúsculas e minúsculas.'; return; }
    senha = chave; guardado(CHAVE, chave); $('senha').value = ''; await abrir();
  } catch (f) { await avisar(comoFalha(f)); } finally { botao.disabled = false; }
});
$('ver').addEventListener('click', () => { const s = $('senha'), m = s.type === 'password'; s.type = m ? 'text' : 'password'; $('ver').textContent = m ? 'Esconder' : 'Mostrar'; });
$('sair').addEventListener('click', () => { esquecer(); mostrar('entrar'); });
$('tentar').addEventListener('click', abrir);
abrir();
