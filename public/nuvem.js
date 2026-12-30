const $ = (id) => document.getElementById(id);
const SETAS = { DoubleUp: '⇈', SingleUp: '↑', FortyFiveUp: '↗', Flat: '→', FortyFiveDown: '↘', SingleDown: '↓', DoubleDown: '⇊' };
const NOMES = { gravacoes: 'Gravações', leituras: 'Leituras', pedidos: 'Pedidos' };
const CHAVE = 'nuvem-senha', MIN = 60_000, DIA = 86_400_000;
const num = (n) => n.toLocaleString('pt-BR');
const hora = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const proximaVolta = () => (Math.floor(Date.now() / DIA) + 1) * DIA;

let senha = null, dados = null, horas = 3, ws = null, tentativas = 0, voltaEm = 0;
try { senha = localStorage.getItem(CHAVE); } catch { /* navegador sem memória */ }

class Falha extends Error { constructor(tipo, extra = {}) { super(tipo); this.tipo = tipo; Object.assign(this, extra); } }

async function sha1(t) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(t)))].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// Separa os motivos: cota estourada nunca vira "senha incorreta".
async function chamar(caminho, opcoes = {}, chave = senha) {
  let r;
  try { r = await fetch(caminho, { cache: 'no-store', ...opcoes, headers: { 'api-secret': chave, accept: 'application/json', 'content-type': 'application/json' } }); }
  catch { throw new Falha('internet'); }
  const texto = await r.text();
  let corpo = null; try { corpo = JSON.parse(texto); } catch { /* página de erro da própria Cloudflare */ }
  if (corpo?.error?.code === 'storage_quota_exceeded') throw new Falha('cota', { voltaEm: corpo.error.voltaEm });
  if (r.status === 429 || (!corpo && /1027|error code: 10\d\d|exceeded/i.test(texto))) throw new Falha('cota', {});
  if (r.status === 401) throw new Falha('senha');
  if (!r.ok || !corpo) throw new Falha('servidor', { mensagem: corpo?.message });
  return corpo;
}

const mostrar = (qual) => { for (const id of ['aviso', 'entrar', 'painel']) $(id).hidden = id !== qual; $('sair').hidden = !senha; };

async function avisar(falha) {
  let titulo, texto, itens = [];
  voltaEm = 0;
  if (falha.tipo === 'cota') {
    voltaEm = falha.voltaEm || proximaVolta();
    titulo = 'O limite gratuito de hoje acabou';
    texto = `Seu Nightscout volta sozinho às ${hora(voltaEm)}. Você não precisa mexer em nada.`;
    let certa = false;
    try { certa = (await chamar('/api/v1/verifyauth')).message?.isAdmin === true; } catch { /* sem resposta: não afirma */ }
    itens = [
      certa ? 'Sua senha está certa. O problema não é ela.' : 'Não troque a senha por causa deste aviso.',
      'As glicemias já guardadas não foram apagadas.',
      'Enquanto isso, veja a glicemia no celular que está com o sensor.',
      'Quem acompanha pelo Nightscout não recebe leituras novas até lá. Avise essas pessoas.',
      'Se acontecer mais de uma vez, mande uma foto desta tela no grupo.',
    ];
  } else if (falha.tipo === 'internet') {
    titulo = 'Sem conexão'; texto = 'Não consegui falar com o seu Nightscout. Confira a internet deste aparelho e tente de novo.';
  } else {
    titulo = 'O Nightscout não respondeu'; texto = falha.mensagem || 'Tente de novo em alguns minutos. Se continuar, avise no grupo.';
  }
  $('aviso-titulo').textContent = titulo; $('aviso-texto').textContent = texto;
  $('aviso-lista').replaceChildren(...itens.map((t) => Object.assign(document.createElement('li'), { textContent: t })));
  mostrar('aviso'); relogio();
}

function relogio() {
  $('aviso-falta').hidden = !voltaEm;
  if (voltaEm) {
    const m = Math.max(0, Math.ceil((voltaEm - Date.now()) / MIN));
    $('aviso-falta').textContent = m >= 60 ? `Faltam ${Math.floor(m / 60)} h ${m % 60} min` : `Faltam ${m} min`;
    if (m === 0) { voltaEm = 0; abrir(); }
  }
  if (dados && !$('painel').hidden) desenharAgora();
}
setInterval(relogio, 20_000);

async function abrir() {
  if (!senha) { mostrar('entrar'); return; }
  try {
    dados = await chamar('/api/nuvem/painel');
    mostrar('painel'); desenhar(); conectar();
  } catch (f) {
    if (f.tipo === 'senha') { esquecer(); $('erro-senha').textContent = 'A senha mudou ou está incorreta. Digite de novo.'; mostrar('entrar'); }
    else await avisar(f instanceof Falha ? f : new Falha('servidor'));
  }
}

function esquecer() { senha = null; dados = null; ws?.close(); ws = null; try { localStorage.removeItem(CHAVE); } catch { /* nada */ } }

// ---------- Ao vivo ----------
function conectar() {
  if (ws && ws.readyState <= 1) return;
  const meu = ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/nuvem/ao-vivo');
  meu.onopen = () => meu.send(JSON.stringify({ senha }));
  meu.onmessage = (e) => {
    if (e.data === 'pong' || !dados) return;
    const m = JSON.parse(e.data);
    if (m.tipo === 'conectado') tentativas = 0;
    if (m.cota) dados.cota = m.cota;
    if (m.tipo === 'glicemias') {
      const porHora = new Map([...dados.glicemias, ...m.itens].map((g) => [g[0], g]));
      dados.glicemias = [...porHora.values()].filter((g) => g[0] > Date.now() - DIA).sort((a, b) => a[0] - b[0]);
    }
    if (m.tipo === 'tratamentos') abrir(); else desenhar();
  };
  meu.onclose = (e) => {
    if (ws !== meu) return;
    ws = null;
    if (!senha || e.code === 4001) return;
    // Espera cada vez mais, para uma falha não gastar a cota de pedidos.
    setTimeout(() => { if (senha && !document.hidden) abrir(); }, Math.min(15, 2 ** tentativas++) * MIN);
  };
}
setInterval(() => { if (ws?.readyState === 1) ws.send('ping'); }, 50_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && senha && !ws && !voltaEm) { tentativas = 0; abrir(); } });

// ---------- Desenho ----------
function desenhar() { desenharAgora(); desenharGrafico(); desenharCota(); desenharDias(); desenharTratamentos(); }

function desenharAgora() {
  const g = dados.glicemias, a = g.at(-1), caixa = $('agora');
  if (!a) { $('valor').textContent = '--'; $('seta').textContent = ''; $('detalhe').textContent = ''; $('idade').textContent = 'Nenhuma glicemia nas últimas 24 horas.'; caixa.className = 'cartao agora'; return; }
  const min = Math.max(0, Math.round((Date.now() - a[0]) / MIN));
  const antes = g.findLast((x) => a[0] - x[0] >= 4.5 * MIN && a[0] - x[0] < 16 * MIN);
  const dif = antes ? Math.round((a[1] - antes[1]) / ((a[0] - antes[0]) / (5 * MIN))) : null;
  $('valor').textContent = a[1]; $('seta').textContent = SETAS[a[2]] ?? '';
  const partes = ['mg/dL'];
  if (dif !== null) partes.push(`${dif > 0 ? '+' : ''}${dif} em 5 min`);
  if (dados.bateria != null) partes.push(`celular ${dados.bateria}%`);
  $('detalhe').textContent = partes.join(' · ');
  $('idade').textContent = min > 15 ? `Sem leitura nova desde ${hora(a[0])}` : min < 1 ? 'agora mesmo' : `há ${min} min`;
  caixa.className = 'cartao agora ' + (a[1] < 70 ? 'baixa' : a[1] > 180 ? 'alta' : 'boa') + (min > 15 ? ' velha' : '');
}

function desenharGrafico() {
  const fim = Date.now(), ini = fim - horas * 60 * MIN, pontos = dados.glicemias.filter((g) => g[0] >= ini), topo = Math.max(300, ...pontos.map((p) => p[1] + 20));
  const X = (t) => 30 + ((t - ini) / (fim - ini)) * 322, Y = (v) => 180 - ((Math.max(v, 40) - 40) / (topo - 40)) * 170;
  const el = (n, at, txt) => { const e = document.createElementNS('http://www.w3.org/2000/svg', n); for (const k in at) e.setAttribute(k, at[k]); if (txt) e.textContent = txt; return e; };
  const itens = [el('rect', { x: 30, width: 322, y: Y(180), height: Y(70) - Y(180), fill: 'var(--range-soft)' })];
  for (const v of [70, 180, topo > 320 ? 400 : 300]) if (v <= topo) itens.push(el('text', { x: 0, y: Y(v) + 4 }, v));
  for (let k = 0; k <= 3; k++) { const t = ini + ((fim - ini) * k) / 3; itens.push(el('text', { x: X(t), y: 197, 'text-anchor': k === 0 ? 'start' : k === 3 ? 'end' : 'middle' }, hora(t))); }
  for (const [t, v] of pontos) itens.push(el('circle', { cx: X(t).toFixed(1), cy: Y(v).toFixed(1), r: horas > 6 ? 1.6 : 2.6, fill: v < 70 ? 'var(--low)' : v > 180 ? 'var(--high)' : 'var(--range)' }));
  $('grafico').replaceChildren(...itens);
  const bons = pontos.filter((p) => p[1] >= 70 && p[1] <= 180).length;
  $('resumo').textContent = pontos.length ? `Entre 70 e 180: ${Math.round((100 * bons) / pontos.length)}% das ${num(pontos.length)} leituras deste período.` : 'Nenhuma leitura neste período.';
}

function desenharCota() {
  const { usado, limite, porcento, voltaEm: volta } = dados.cota;
  $('cota-pct').textContent = `${Math.min(100, Math.round(porcento))}%`;
  $('cota-barras').replaceChildren(...Object.keys(NOMES).map((k) => {
    const p = Math.min(100, (100 * usado[k]) / limite[k]), d = document.createElement('div'), l = document.createElement('div'), t = document.createElement('div'), i = document.createElement('i');
    d.className = 'barra'; t.className = 'trilho'; i.style.width = p + '%'; i.className = p >= 90 ? 'cheio' : p >= 70 ? 'meio' : '';
    l.append(Object.assign(document.createElement('span'), { textContent: NOMES[k] }), Object.assign(document.createElement('strong'), { textContent: `${num(usado[k])} / ${num(limite[k])}` }));
    t.append(i); d.append(l, t); return d;
  }));
  const zera = `Volta a zero todo dia às ${hora(volta)}.`;
  $('cota-nota').textContent = porcento >= 70
    ? `Atenção: está perto do limite. Se chegar a 100%, o Nightscout para e volta sozinho às ${hora(volta)}. Feche as páginas abertas que não estiver usando.`
    : `${zera} Contagem aproximada, só deste Nightscout.`;
}

function desenharDias() {
  const dias = dados.diasAnteriores ?? [], limite = dados.cota.limite;
  $('dias').hidden = !dias.length;
  $('dias-lista').replaceChildren(...dias.map((d) => {
    const maior = Math.max(...Object.keys(NOMES).map((k) => (100 * d[k]) / limite[k])), data = new Date(d.fim).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
    return Object.assign(document.createElement('li'), { textContent: `Até ${data} às ${hora(d.fim)}: ${Math.round(maior)}% do limite. ${Object.keys(NOMES).map((k) => `${NOMES[k]} ${num(d[k])}`).join(', ')}.` });
  }));
}

function desenharTratamentos() {
  $('tratamentos').replaceChildren(...dados.tratamentos.slice(0, 20).map((t) => {
    const p = [];
    if (t.carbs) p.push(`${num(t.carbs)} g de carboidrato`);
    if (t.insulin) p.push(`${num(t.insulin)} U de insulina`);
    if (t.notes) p.push(t.notes);
    return Object.assign(document.createElement('li'), { textContent: `${hora(Date.parse(t.created_at))}: ${p.join(', ') || t.eventType || 'anotação'}` });
  }));
}

// ---------- Botões ----------
$('entrar').addEventListener('submit', async (e) => {
  e.preventDefault();
  const botao = e.submitter, chave = await sha1($('senha').value.trim());
  botao.disabled = true; $('erro-senha').textContent = '';
  try {
    const r = await chamar('/api/v1/verifyauth', {}, chave);
    if (r.message?.isAdmin !== true) { $('erro-senha').textContent = 'Senha incorreta. Confira as letras maiúsculas e minúsculas.'; return; }
    senha = chave; try { localStorage.setItem(CHAVE, chave); } catch { /* só nesta visita */ }
    $('senha').value = '';
    await abrir();
  } catch (f) { await avisar(f instanceof Falha ? f : new Falha('servidor')); }
  finally { botao.disabled = false; }
});
$('ver').addEventListener('click', () => { const s = $('senha'), m = s.type === 'password'; s.type = m ? 'text' : 'password'; $('ver').textContent = m ? 'Esconder' : 'Mostrar'; });
$('sair').addEventListener('click', () => { esquecer(); mostrar('entrar'); });
$('tentar').addEventListener('click', abrir);
document.querySelector('.abas').addEventListener('click', (e) => {
  if (!e.target.dataset.h) return;
  horas = +e.target.dataset.h;
  for (const b of e.currentTarget.children) b.setAttribute('aria-pressed', b === e.target);
  desenharGrafico();
});
$('anotar').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target), carbs = +f.get('carbs') || undefined, insulin = +f.get('insulin') || undefined, notes = f.get('notes').trim() || undefined, msg = $('anotar-msg');
  if (!carbs && !insulin && !notes) { msg.textContent = 'Preencha pelo menos um campo.'; return; }
  const eventType = carbs && insulin ? 'Meal Bolus' : carbs ? 'Carb Correction' : insulin ? 'Correction Bolus' : 'Note';
  e.submitter.disabled = true; msg.textContent = '';
  try {
    const [t] = await chamar('/api/v1/treatments', { method: 'POST', body: JSON.stringify({ eventType, carbs, insulin, notes, enteredBy: 'página', created_at: new Date().toISOString() }) });
    if (!dados.tratamentos.some((x) => x._id === t._id)) dados.tratamentos.unshift(t);
    desenharTratamentos(); e.target.reset(); msg.textContent = 'Anotação salva.';
  } catch (x) { if (x.tipo === 'cota') await avisar(x); else msg.textContent = 'Não consegui salvar. Tente de novo.'; }
  finally { e.submitter.disabled = false; }
});

abrir();
