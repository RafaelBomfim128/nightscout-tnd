const $ = (id) => document.getElementById(id), dorme = (ms) => new Promise((r) => setTimeout(r, ms));
const FALHAS = {
  recusou: 'Você não autorizou, então nada foi instalado. Se foi sem querer, toque em "Já tenho conta: entrar" de novo.',
  expirou: 'A autorização demorou demais ou foi aberta em outro navegador. Toque em "Já tenho conta: entrar" de novo.',
  autorizacao: 'A Cloudflare não concluiu a autorização. Confirme o e-mail da sua conta e tente de novo.',
  configurar: 'O criador ainda não foi ligado à Cloudflare. Avise os administradores.',
};
let contas = [], versao = null, alvo = null, resultado = null;

function criar(nome, props = {}, ...filhos) { const e = Object.assign(document.createElement(nome), props); e.append(...filhos); return e; }
function mostrar(tela, passo) {
  for (const t of document.querySelectorAll('.tela')) t.hidden = t.id !== 't-' + tela;
  [...$('passos').children].forEach((li, i) => { li.className = i < passo ? 'feito' : ''; if (i === passo) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); });
  scrollTo(0, 0);
}
function erro(texto) { $('erro').textContent = texto ?? ''; $('erro').hidden = !texto; if (texto) scrollTo(0, 0); }

async function chamar(rota, corpo) {
  let r, j;
  try { r = await fetch('/api/' + rota, { method: corpo ? 'POST' : 'GET', cache: 'no-store', headers: { 'x-criador': '1', ...(corpo ? { 'content-type': 'application/json' } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined }); j = await r.json(); }
  catch { throw Object.assign(new Error('Sem conexão. Confira a internet e tente de novo.'), { codigo: 'internet' }); }
  if (!r.ok) throw Object.assign(new Error(j.mensagem ?? 'Algo deu errado. Tente de novo.'), { codigo: j.erro });
  return j;
}
// Rede de celular falha: tenta cada etapa até 3 vezes antes de desistir.
async function insistir(f) { for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (i >= 2 || !['internet', 'interno', 'espera'].includes(e.codigo)) throw e; await dorme(1500 * (i + 1)); } } }
const sha1 = async (t) => [...new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(t)))].map((x) => x.toString(16).padStart(2, '0')).join('');

// ---------- Escolher ----------
const contaAtual = () => contas.find((c) => c.id === $('conta').value) ?? contas[0];
async function carregar() {
  mostrar('escolher', 1); document.documentElement.className = '';
  // Enquanto a Cloudflare não responde, só aparece o "Procurando": nada de botões para tocar por engano.
  for (const id of ['caixa-conta', 'existentes', 'outro-ns', 'novo', 'sair']) $(id).hidden = true;
  $('carregando').hidden = false; const demora = setTimeout(() => { $('carregando-texto').textContent = 'Ainda procurando. Com a internet lenta, demora um pouco mais.'; }, 8000);
  try { [contas, versao] = await Promise.all([insistir(() => chamar('contas')), fetch('/versao.json').then((r) => r.json()).then((j) => j.versao).catch(() => null)]); }
  catch (e) { mostrar('inicio', 0); if (e.codigo !== 'sessao') erro(e.message); return; } finally { clearTimeout(demora); }
  if (!contas.length) { mostrar('inicio', 0); erro('Não achei nenhuma conta na autorização. Entre de novo e escolha a sua conta.'); return; }
  $('conta').replaceChildren(...contas.map((c) => criar('option', { value: c.id, textContent: c.nome }))); $('caixa-conta').hidden = contas.length < 2;
  $('carregando').hidden = true; $('sair').hidden = false; desenharConta();
}
function desenharConta() {
  const c = contaAtual(), nossos = c.programas.filter((p) => p.nosso), outros = c.programas.filter((p) => !p.nosso);
  $('existentes').hidden = !nossos.length; $('novo').hidden = nossos.length > 0; $('campo-nome').hidden = false; $('cancelar').hidden = true; alvo = null;
  $('titulo-form').textContent = 'Dados do Nightscout'; $('criar').textContent = 'Criar meu Nightscout'; previa();
  $('lista-existentes').replaceChildren(...nossos.map((p) => {
    const emDia = versao && p.versao === versao, b1 = criar('button', { type: 'button', textContent: emDia ? 'Instalar de novo' : 'Atualizar', className: emDia ? 'leve' : '' }), b2 = criar('button', { type: 'button', className: 'leve', textContent: 'Trocar a senha' });
    b1.onclick = () => instalar({ nome: p.nome, atualizar: true });
    b2.onclick = () => { alvo = p.nome; $('novo').hidden = false; $('campo-nome').hidden = true; $('cancelar').hidden = false; $('titulo-form').textContent = `Nova senha de ${p.nome}`; $('criar').textContent = 'Trocar a senha'; $('novo').scrollIntoView(); };
    return criar('div', { className: 'existente' }, criar('strong', { textContent: `${p.nome}.${c.subdominio}.workers.dev` }), criar('p', { className: 'nota', textContent: emDia ? `Versão ${p.versao}, a mais nova.` : `Versão ${p.versao ?? 'antiga'}. Atualizar não apaga as glicemias nem muda a senha.` }), b1, b2);
  }));
  $('outro-ns').hidden = !outros.length;
  $('outro-ns').textContent = outros.length ? `Esta conta também tem outro Nightscout (${outros.map((p) => p.nome).join(', ')}). Os dois dividem o limite gratuito do dia. Depois que o novo estiver funcionando, pare de enviar para o antigo.` : '';
}
const arrumar = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-/, '');
function previa() {
  const n = arrumar($('nome').value), p = $('previa'), c = contaAtual(); if (n !== $('nome').value) $('nome').value = n;
  const limpo = n.replace(/-$/, ''); p.className = 'previa';
  if (!limpo) { p.textContent = ''; return null; }
  if (limpo.length < 3) { p.textContent = 'Use pelo menos 3 letras.'; p.className += ' ruim'; return null; }
  if (c?.usados.includes(limpo)) { p.textContent = 'Você já usa este nome nesta conta. Escolha outro.'; p.className += ' ruim'; return null; }
  p.textContent = c?.subdominio ? `${limpo}.${c.subdominio}.workers.dev` : `${limpo}.tnd-xxxxxxx.workers.dev (o meio é sorteado)`;
  return limpo;
}
$('nome').addEventListener('input', previa); $('conta').addEventListener('change', desenharConta);
$('mostrar-novo').addEventListener('click', () => { $('novo').hidden = false; $('novo').scrollIntoView(); });
$('cancelar').addEventListener('click', desenharConta);
$('sugerir').addEventListener('click', () => {
  // Sem letras e números que se confundem (0 e O, 1 e l)
  const letras = 'abcdefghjkmnpqrstuvwxyz', numeros = '23456789', sorteio = crypto.getRandomValues(new Uint32Array(16));
  $('senha').value = [...sorteio].map((x, i) => (i % 4 === 3 ? numeros[x % numeros.length] : letras[x % letras.length])).join(''); $('anotei').checked = false;
});
$('novo').addEventListener('submit', (e) => {
  e.preventDefault(); erro();
  const nome = alvo ?? previa(), senha = $('senha').value.trim();
  if (!nome) { erro('Confira o nome do endereço.'); $('nome').focus(); return; }
  if (!/^[A-Za-z0-9]{12,64}$/.test(senha)) { erro('A senha precisa ter 12 ou mais caracteres, só letras e números, sem acento nem espaço.'); return; }
  if (!$('anotei').checked) { erro('Anote a senha e marque a caixinha. Ela não aparece de novo depois.'); return; }
  instalar({ nome, senha, atualizar: !!alvo });
});
$('sair').addEventListener('click', async () => { await chamar('sair', {}).catch(() => {}); location.href = '/'; });

// ---------- Instalar ----------
function andamento(texto, pct) { $('and-texto').textContent = texto; $('barra').setAttribute('aria-valuenow', Math.round(pct)); $('barra').firstElementChild.style.width = pct + '%'; }
async function instalar({ nome, senha, atualizar }) {
  erro(); mostrar('andamento', 1); $('and-titulo').textContent = senha && atualizar ? 'Trocando a senha…' : atualizar ? 'Atualizando…' : 'Criando…'; andamento('Preparando a sua conta…', 5);
  const segurar = (e) => e.preventDefault(); addEventListener('beforeunload', segurar);
  try {
    const c = contaAtual(), hash = senha ? await sha1(senha) : undefined, i = await insistir(() => chamar('instalar/inicio', { conta: c.id, nome, atualizar }));
    let a = i.andamento;
    for (let k = 0; k < i.lotes.length; k++) { andamento(`Enviando os arquivos: parte ${k + 1} de ${i.lotes.length}…`, 10 + (60 * k) / i.lotes.length); a = (await insistir(() => chamar('instalar/lote', { andamento: a, arquivos: i.lotes[k] }))).andamento; }
    andamento('Ligando o Nightscout…', 75);
    await insistir(() => chamar('instalar/fim', { andamento: a, senha: hash }));
    andamento('Ativando o endereço. Na primeira vez, pode levar alguns minutos…', 85);
    const noAr = await esperar(i.endereco, i.versao, hash);
    await chamar('sair', {}).catch(() => {}); // a autorização não é mais necessária
    resultado = { endereco: i.endereco, senha }; pronto({ atualizar, noAr });
  } catch (e) {
    if (e.codigo === 'sessao') { mostrar('inicio', 0); erro(e.message); } else { mostrar('escolher', 1); erro(e.message); }
  } finally { removeEventListener('beforeunload', segurar); }
}
async function esperar(endereco, v, hash) {
  for (let i = 0; i < 48; i++) {
    try {
      const s = await (await fetch(endereco + '/api/v1/status.json', { cache: 'no-store', signal: AbortSignal.timeout(8000) })).json();
      if (s.servidor?.endsWith(' ' + v)) { if (!hash) return true; const a = await (await fetch(endereco + '/api/v1/verifyauth', { cache: 'no-store', headers: { 'api-secret': hash } })).json(); if (a.message?.isAdmin) return true; }
    } catch { /* o endereço ainda está sendo ativado */ }
    andamento('Ativando o endereço. Na primeira vez, pode levar alguns minutos…', 85 + Math.min(14, i / 3)); await dorme(5000);
  }
  return false;
}
function pronto({ atualizar, noAr }) {
  const { endereco, senha } = resultado; mostrar('pronto', 2);
  $('pronto-titulo').textContent = atualizar ? (senha ? 'Senha trocada' : 'Nightscout atualizado') : 'Seu Nightscout está pronto';
  $('pronto-texto').textContent = !noAr ? 'A instalação terminou, mas o endereço ainda está sendo ativado. Guarde os dados e abra daqui a alguns minutos.' : senha ? (atualizar ? 'Coloque a senha nova no xDrip e em todos os aplicativos que usam este Nightscout.' : 'Guarde o endereço e a senha. A senha não aparece de novo.') : 'As glicemias e a senha continuam as mesmas.';
  $('p-endereco').textContent = endereco; $('abrir').href = endereco; $('bloco-senha').hidden = $('ligar').hidden = !senha; $('copiar-tudo').hidden = !senha;
  $('p-senha').textContent = senha ?? ''; $('p-xdrip').textContent = senha ? `https://${senha}@${new URL(endereco).host}/api/v1/` : '';
}
async function copiar(botao, texto) { const antes = botao.textContent; try { await navigator.clipboard.writeText(texto); botao.textContent = 'Copiado'; } catch { botao.textContent = 'Segure o dedo no texto para copiar'; } setTimeout(() => { botao.textContent = antes; }, 2500); }
$('copiar-tudo').addEventListener('click', (e) => copiar(e.target, `Meu Nightscout\nEndereço: ${resultado.endereco}\nSenha (API Secret): ${resultado.senha}\nxDrip, URL base: ${$('p-xdrip').textContent}`));
for (const b of document.querySelectorAll('[data-copiar]')) b.addEventListener('click', () => copiar(b, $(b.dataset.copiar).textContent));

const q = new URLSearchParams(location.search); if (location.search) history.replaceState(null, '', '/');
if (q.get('etapa') === 'escolher') carregar(); else { mostrar('inicio', 0); if (q.get('erro')) erro(FALHAS[q.get('erro')] ?? FALHAS.autorizacao); }
