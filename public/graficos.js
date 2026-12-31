// Desenho dos gráficos. Todo texto entra com textContent.
export const num = (n, casas = 1) => n.toLocaleString('pt-BR', { maximumFractionDigits: casas });
export const hora = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
export const COR = { baixa: 'var(--baixa)', alvo: 'var(--alvo)', alta: 'var(--alta)' };
const TINTA = { baixa: '#fff', alvo: '#06281e', alta: '#2b1b00' };
export const classe = (v, f) => (v < f.baixa ? 'baixa' : v > f.alta ? 'alta' : 'alvo');

export function criar(nome, props = {}, ...filhos) {
  const e = document.createElement(nome);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v; else if (k === 'vars') for (const c in v) e.style.setProperty(c, v[c]); else if (k in e && k !== 'style') e[k] = v; else e.setAttribute(k, v);
  }
  e.append(...filhos.filter((f) => f !== null && f !== undefined && f !== false));
  return e;
}
const S = (nome, at = {}, texto) => { const e = document.createElementNS('http://www.w3.org/2000/svg', nome); for (const k in at) e.setAttribute(k, at[k]); if (texto !== undefined) e.textContent = texto; return e; };

// Mira e dica: funcionam com dedo, mouse e teclado.
function interagir(caixa, svg, xs, dica, base) {
  if (!xs.length) return;
  const mira = S('line', { class: 'mira', y1: 6, y2: base, visibility: 'hidden' }), bolha = criar('div', { class: 'dica', hidden: true }); let i = xs.length - 1;
  svg.append(mira); caixa.append(bolha); caixa.tabIndex = 0;
  const ir = (n) => {
    i = Math.max(0, Math.min(xs.length - 1, n)); mira.setAttribute('x1', xs[i]); mira.setAttribute('x2', xs[i]); mira.setAttribute('visibility', 'visible');
    const [forte, resto] = dica(i); bolha.replaceChildren(criar('b', { textContent: forte }), '\n' + resto); bolha.hidden = false;
    const l = caixa.clientWidth; bolha.style.left = Math.max(0, Math.min(l - bolha.offsetWidth, xs[i] - bolha.offsetWidth / 2)) + 'px';
  };
  const some = () => { bolha.hidden = true; mira.setAttribute('visibility', 'hidden'); };
  const perto = (e) => { const x = e.clientX - svg.getBoundingClientRect().left; let m = 0; for (let k = 1; k < xs.length; k++) if (Math.abs(xs[k] - x) < Math.abs(xs[m] - x)) m = k; ir(m); };
  caixa.onpointermove = perto; caixa.onpointerdown = perto; caixa.onpointerleave = some; caixa.onblur = some; caixa.onfocus = () => { if (caixa.matches(':focus-visible')) ir(i); };
  caixa.onkeydown = (e) => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); ir(i + d); } };
}

function base(caixa, altura, rotulo) {
  const L = Number(caixa.dataset.largura) || Math.max(260, caixa.clientWidth || 340), svg = S('svg', { viewBox: `0 0 ${L} ${altura}`, height: altura, role: 'img', 'aria-label': rotulo });
  caixa.replaceChildren(svg); return { L, svg };
}
function eixoY(svg, Y, L, topo, f) {
  svg.append(S('rect', { x: 34, width: L - 38, y: Y(f.alta), height: Y(f.baixa) - Y(f.alta), fill: 'var(--alvo-soft)' }));
  for (const v of [f.baixa, f.alta]) svg.append(S('line', { class: 'ref', x1: 34, x2: L - 4, y1: Y(v), y2: Y(v) }), S('text', { x: 0, y: Y(v) + 4 }, v));
  for (const v of topo > 330 ? [250, 350] : [250, 300]) if (v <= topo && v - f.alta > 25) svg.append(S('line', { class: 'fio', x1: 34, x2: L - 4, y1: Y(v), y2: Y(v) }), S('text', { x: 0, y: Y(v) + 4 }, v));
}

export function graficoAgora(caixa, { glicemias, tratamentos, horas, faixa }) {
  const fim = Date.now(), ini = fim - horas * 3_600_000, pts = glicemias.filter((g) => g[0] >= ini && g[0] <= fim), H = caixa.clientWidth > 520 ? 370 : 250, chao = H - 40;
  const { L, svg } = base(caixa, H, `Glicemias das últimas ${horas} horas`), topo = Math.max(260, ...pts.map((p) => p[1] + 15));
  const X = (t) => 38 + ((t - ini) / (fim - ini)) * (L - 48), Y = (v) => chao - ((Math.max(v, 40) - 40) / (topo - 40)) * (chao - 8);
  eixoY(svg, Y, L, topo, faixa);
  const n = L > 520 ? 6 : 3; for (let k = 0; k <= n; k++) { const t = ini + ((fim - ini) * k) / n; svg.append(S('text', { x: X(t), y: H - 4, 'text-anchor': k === 0 ? 'start' : k === n ? 'end' : 'middle' }, hora(t))); }
  for (const t of tratamentos) {
    const ms = Date.parse(t.created_at); if (ms < ini || ms > fim || !(t.carbs || t.insulin)) continue;
    const g = S('g'), x = X(ms); g.append(S('circle', { cx: x, cy: chao + 11, r: 8, fill: 'var(--brand)' }), S('text', { x, y: chao + 15, 'text-anchor': 'middle', style: 'fill:var(--on);font-weight:700;font-size:11px' }, t.carbs && t.insulin ? '+' : t.carbs ? 'C' : 'I')); svg.append(g);
  }
  const r = pts.length > L / 3 ? 1.8 : pts.length > L / 7 ? 2.6 : 4;
  for (const [t, v] of pts) svg.append(S('circle', { cx: X(t).toFixed(1), cy: Y(v).toFixed(1), r, fill: COR[classe(v, faixa)], ...(r === 4 ? { stroke: 'var(--card)', 'stroke-width': 1.5 } : {}) }));
  if (!pts.length) svg.append(S('text', { x: L / 2, y: 100, 'text-anchor': 'middle' }, 'Nenhuma leitura neste período'));
  interagir(caixa, svg, pts.map((p) => X(p[0])), (i) => {
    const [t, v] = pts[i], perto = tratamentos.filter((x) => Math.abs(Date.parse(x.created_at) - t) < 5 * 60_000).map(descrever).filter(Boolean);
    return [`${v} mg/dL`, [hora(t), ...perto].join('\n')];
  }, chao);
}

export function descrever(t) {
  const p = [];
  if (t.carbs) p.push(`${num(t.carbs)} g de carboidrato`); if (t.insulin) p.push(`${num(t.insulin, 2)} U de insulina`); if (t.notes) p.push(String(t.notes));
  return p.join(', ') || String(t.eventType || '');
}

// Padrão do dia: linha do meio, metade central e 90% das leituras, de meia em meia hora. A última ponta repete a primeira.
export function graficoPadrao(caixa, curva, faixa) {
  const H = Number(caixa.dataset.altura) || 250, chao = H - 24, val = [...curva, curva[0]].map((p, k) => p && { k, p }).filter(Boolean), { L, svg } = base(caixa, H, 'Padrão do dia: faixa de valores em cada horário'), topo = Math.max(260, ...val.map((x) => x.p[4] + 15));
  const X = (k) => 42 + (k / 48) * (L - 54), Y = (v) => chao - ((Math.max(v, 40) - 40) / (topo - 40)) * (chao - 8), n1 = (n) => n.toFixed(1), relogio = (k) => `${Math.floor(k / 2) % 24}h${k % 2 ? '30' : ''}`;
  eixoY(svg, Y, L, topo, faixa);
  const grupos = []; for (const x of val) { const u = grupos.at(-1); if (u && u.at(-1).k === x.k - 1) u.push(x); else grupos.push([x]); }
  for (const u of grupos) {
    const linha = (q, l = u) => l.map((x) => `${n1(X(x.k))},${n1(Y(x.p[q]))}`).join('L'), area = (a, b) => `M${linha(b)}L${linha(a, u.toReversed())}Z`;
    svg.append(S('path', { d: area(0, 4), fill: 'var(--brand)', opacity: .16 }), S('path', { d: area(1, 3), fill: 'var(--brand)', opacity: .3 }), S('path', { d: 'M' + linha(2), fill: 'none', stroke: 'var(--brand)', 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  }
  for (const h of [0, 6, 12, 18, 24]) svg.append(S('text', { x: X(h * 2), y: H - 4, 'text-anchor': h === 0 ? 'start' : h === 24 ? 'end' : 'middle' }, `${h}h`));
  interagir(caixa, svg, val.map((x) => X(x.k)), (j) => { const { k, p } = val[j]; return [`Valor do meio: ${p[2]}`, `Por volta de ${relogio(k)}\nMetade das leituras: ${p[1]} a ${p[3]}\n9 de cada 10: ${p[0]} a ${p[4]}`]; }, chao);
}

// Um dia, da meia-noite à meia-noite. Pequeno: só o desenho. Grande: horários, anotações e valores ao tocar.
export function graficoDia(caixa, dia, passo, faixa, grande) {
  const H = grande ? 270 : Number(caixa.dataset.altura) || 74, chao = grande ? H - 40 : H - 4, esq = grande ? 42 : 2, { L, svg } = base(caixa, H, `Glicemias de ${dia.data.split('-').reverse().join('/')}`), pts = dia.linha.map((v, k) => [k * passo, v]).filter((p) => p[1]), topo = Math.max(260, dia.max + 15);
  const X = (m) => esq + (m / 1440) * (L - esq - (grande ? 10 : 2)), Y = (v) => chao - ((Math.max(v, 40) - 40) / (topo - 40)) * (chao - (grande ? 8 : 3)), n1 = (n) => n.toFixed(1);
  if (grande) eixoY(svg, Y, L, topo, faixa); else svg.append(S('rect', { x: X(0), width: X(1440) - X(0), y: Y(faixa.alta), height: Y(faixa.baixa) - Y(faixa.alta), fill: 'var(--alvo-soft)' }));
  const grupos = []; for (const p of pts) { const u = grupos.at(-1); if (u && p[0] - u.at(-1)[0] <= 30) u.push(p); else grupos.push([p]); }
  for (const u of grupos) {
    // Pinta só o pedaço que passou do limite
    for (const [lim, corta, cor] of [[faixa.alta, Math.max, 'var(--alta)'], [faixa.baixa, Math.min, 'var(--baixa)']]) if (u.some((p) => corta(p[1], lim) !== lim)) svg.append(S('path', { d: `M${n1(X(u[0][0]))},${n1(Y(lim))}L${u.map((p) => `${n1(X(p[0]))},${n1(Y(corta(p[1], lim)))}`).join('L')}L${n1(X(u.at(-1)[0]))},${n1(Y(lim))}Z`, fill: cor, opacity: .75 }));
    svg.append(S('path', { d: 'M' + u.map((p) => `${n1(X(p[0]))},${n1(Y(p[1]))}`).join('L') + (u.length === 1 ? 'h1' : ''), fill: 'none', stroke: 'var(--ink)', 'stroke-width': grande ? 2 : 1.4, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  }
  if (!grande) return;
  for (const h of [0, 6, 12, 18, 24]) svg.append(S('text', { x: X(h * 60), y: H - 4, 'text-anchor': h === 0 ? 'start' : h === 24 ? 'end' : 'middle' }, `${h}h`));
  for (const [m, c, u] of dia.notas) svg.append(S('circle', { cx: X(m), cy: chao + 11, r: 8, fill: 'var(--brand)' }), S('text', { x: X(m), y: chao + 15, 'text-anchor': 'middle', style: 'fill:var(--on);font-weight:700;font-size:11px' }, c && u ? '+' : c ? 'C' : 'I'));
  interagir(caixa, svg, pts.map((p) => X(p[0])), (j) => { const [m, v] = pts[j]; return [`${v} mg/dL`, [relogioDe(m), ...dia.notas.filter((x) => Math.abs(x[0] - m) <= Math.max(5, passo)).map((x) => descrever({ carbs: x[1], insulin: x[2] }))].join('\n')]; }, chao);
}
export const relogioDe = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

const juntar = (f) => ({ baixa: f[0] + f[1], alvo: f[2], alta: f[3] + f[4] });
export const daLinha = (d) => juntar([d.muitoBaixo, d.baixo, d.alvo, d.alto, d.muitoAlto]);

// Colunas de 100%: baixa embaixo, na faixa no meio, alta em cima.
export function colunas(caixa, itens, rotulo) {
  const H = Number(caixa.dataset.altura) || 190, chao = H - 22, { L, svg } = base(caixa, H, rotulo), passo = (L - 40) / itens.length, larg = Math.min(24, Math.max(2, passo - (passo > 6 ? 3 : 1))), xs = [];
  for (const v of [0, 50, 100]) { const y = chao - (v / 100) * (chao - 8); svg.append(S('line', { class: 'fio', x1: 36, x2: L, y1: y, y2: y }), S('text', { x: 0, y: y + 4 }, v + '%')); }
  const cada = Math.ceil(itens.length / (L > 520 ? 12 : 6));
  itens.forEach((it, i) => {
    const cx = 38 + passo * (i + .5); xs.push(cx); let y = chao;
    if (it.p) for (const k of ['baixa', 'alvo', 'alta']) { const h = (it.p[k] / 100) * (chao - 8); if (h <= 0) continue; svg.append(S('rect', { x: cx - larg / 2, y: y - h, width: larg, height: Math.max(1, h - 2), rx: Math.min(3, larg / 4), fill: COR[k] })); y -= h; }
    if (i % cada === 0) svg.append(S('text', { x: cx, y: H - 4, 'text-anchor': 'middle' }, it.curto));
  });
  interagir(caixa, svg, xs, (i) => { const { p, nome } = itens[i]; return p ? [`Na faixa: ${num(p.alvo)}%`, `${nome}\nBaixa: ${num(p.baixa)}%\nAlta: ${num(p.alta)}%`] : ['Sem dados', nome]; }, chao);
}

export function barraPartida(p, fina = false) {
  const nomes = { baixa: 'Baixa', alvo: 'Na faixa', alta: 'Alta' };
  return criar('div', { class: 'partida' + (fina ? ' fina' : ''), role: 'img', 'aria-label': Object.keys(nomes).map((k) => `${nomes[k]}: ${num(p[k])}%`).join(', ') },
    ...Object.keys(nomes).filter((k) => p[k] > 0).map((k) => { const i = criar('i', { vars: { '--c': COR[k], '--t': TINTA[k] }, title: `${nomes[k]}: ${num(p[k])}%` }); i.style.flex = `${p[k]} 1 0`; if (!fina && p[k] >= 14) i.textContent = Math.round(p[k]) + '%'; return i; }));
}
// Título da aba do navegador, como no Nightscout: "187 +7 ↗". O sinal invisível no fim impede que a seta vire figurinha.
const SETA = { DoubleUp: '⇈', SingleUp: '↑', FortyFiveUp: '↗', Flat: '→', FortyFiveDown: '↘', SingleDown: '↓', DoubleDown: '⇊' };
export const tituloDaAba = (valor, dif, tendencia) => [valor, dif === null ? '' : dif < 0 ? dif : '+' + dif, SETA[tendencia] ? SETA[tendencia] + '\uFE0E' : ''].filter((x) => x !== '').join(' ');
export const legenda = () => [['baixa', 'Baixa'], ['alvo', 'Na faixa'], ['alta', 'Alta']].map(([k, t]) => criar('span', { vars: { '--c': COR[k] }, textContent: t }));

export function mapaSemana(mapa, faixa) {
  const nomes = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'], cab = criar('tr', {}, criar('th', {}, criar('span', { class: 'so-leitor', textContent: 'Dia' })), ...Array.from({ length: 24 }, (_, h) => criar('th', { scope: 'col', textContent: `${h}h` })));
  return criar('table', { class: 'mapa' }, criar('thead', {}, cab), criar('tbody', {}, ...mapa.map((l, d) => criar('tr', {}, criar('th', { scope: 'row', textContent: nomes[d] }), ...l.map((v) => { const k = v === null ? null : classe(v, faixa); return criar('td', { textContent: v ?? '', vars: k ? { '--c': COR[k], '--t': TINTA[k] } : {} }); })))));
}
