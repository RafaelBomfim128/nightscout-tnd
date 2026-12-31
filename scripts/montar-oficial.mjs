// Copia a página oficial do Nightscout para public/, já montada. Quem chama é o scripts/nightscout.mjs (npm run nightscout).
// Uso direto: node scripts/montar-oficial.mjs <pasta com o conteúdo de /opt/app da imagem Docker oficial>
// O programa oficial (bundle) entra sem alteração. Só mudam os arquivos HTML, os endereços de fontes e a tradução em português.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const origem = resolve(process.argv[2] ?? ''), destino = resolve(import.meta.dirname, '../public');
const pacotes = join(origem, 'node_modules/.cache/_ns_cache/public/js');
if (!existsSync(join(pacotes, 'bundle.app.js'))) throw new Error('Não achei o bundle.app.js nesta pasta.');
const ejs = createRequire(join(origem, 'package.json'))('ejs'), versao = JSON.parse(readFileSync(join(origem, 'package.json'), 'utf8')).version;

for (const p of ['bundle', 'css', 'images', 'audio', 'glyphs', 'font', 'translations', 'js', 'report', 'admin', 'clock']) rmSync(join(destino, p), { recursive: true, force: true });
for (const p of ['css', 'images', 'audio', 'glyphs', 'font', 'report', 'admin']) cpSync(join(origem, 'static', p), join(destino, p), { recursive: true });
cpSync(join(origem, 'translations'), join(destino, 'translations'), { recursive: true });
mkdirSync(join(destino, 'bundle/js'), { recursive: true });
for (const a of ['bundle.app.js', 'bundle.app.js.LICENSE.txt', 'bundle.clock.js', 'bundle.clock.js.LICENSE.txt']) cpSync(join(pacotes, a), join(destino, 'bundle/js', a));
mkdirSync(join(destino, 'js')); for (const a of ['client.js', 'reportinit.js', 'profileinit.js', 'foodinit.js']) cpSync(join(origem, 'static/js', a), join(destino, 'js', a));
// A imagem Docker não traz a licença: sem ela na pasta, fica a que já está aqui.
mkdirSync(join(destino, 'nightscout'), { recursive: true }); for (const a of ['LICENSE', 'COPYRIGHT']) if (existsSync(join(origem, a))) cpSync(join(origem, a), join(destino, `nightscout/${a}.txt`));

// Tradução: corrige erros da oficial e completa o que falta (scripts/traducao-br.json).
const br = join(destino, 'translations/pt_BR.json'), textos = JSON.parse(readFileSync(br, 'utf8')), nossos = JSON.parse(readFileSync(join(import.meta.dirname, 'traducao-br.json'), 'utf8'));
writeFileSync(br, JSON.stringify({ ...textos, ...nossos }, null, 2) + '\n');

// Peças do servidor oficial usadas aqui como são: leitura das variáveis (BG_HIGH, ENABLE...) e regras de permissão.
const pecas = resolve(import.meta.dirname, '../src/nightscout'); mkdirSync(pecas, { recursive: true });
for (const [de, para] of [['lib/settings.js', 'settings.js'], ['lib/constants.json', 'constants.json'], ['node_modules/shiro-trie/index.js', 'shiro-trie.js']]) cpSync(join(origem, de), join(pecas, para));
writeFileSync(join(pecas, 'package.json'), '{ "type": "commonjs" }\n');
writeFileSync(join(pecas, 'versao.js'), `exports.NIGHTSCOUT = '${versao}'; // escrito por scripts/montar-oficial.mjs\n`);

// Não busca fontes no Google: a página da família não precisa avisar ninguém que foi aberta.
for (const a of ['main.css', 'report.css']) { const c = join(destino, 'css', a); writeFileSync(c, readFileSync(c, 'utf8').replace(/@import url\(["']?(?:https?:)?\/\/fonts\.googleapis[^;]*;\s*/g, '')); }

function trocar(html, pares, nome) {
  for (const [de, para] of pares) { const novo = html.replace(de, para); if (novo === html) throw new Error(`${nome}: não achei ${de}. O Nightscout mudou; confira o montador.`); html = novo; }
  return html;
}
async function pagina(modelo, saida, dados, pares) {
  const html = await ejs.renderFile(join(origem, 'views', modelo), { locals: { bundle: '/bundle', cachebuster: versao }, settings: {}, title: '', type: '', ...dados });
  mkdirSync(join(destino, saida, '..'), { recursive: true }); writeFileSync(join(destino, saida), trocar(html, pares, modelo));
}
// O servidor oficial avisa o alfabeto no cabeçalho da resposta. Arquivo parado não avisa: sem o charset, "ê" vira "Ãª".
const semBusca = [/<head>/, '<head>\n  <meta charset="utf-8">\n  <meta name="robots" content="noindex">'], semManifesto = [/\s*<link rel="manifest"[^>]*>/, ''], ligacao = [/<script src="\/?socket\.io\/socket\.io\.js"><\/script>/, '<script src="/oficial.js"></script>'], fechar = [/<a href="\/" class="closeButton/, '<a href="/completo" class="closeButton'];
await pagina('index.html', 'completo.html', { type: 'index' }, [semBusca, ligacao,
  [/<script>\s*if \('serviceWorker' in navigator\)[\s\S]*?<\/script>/, ''], semManifesto,
  [/<li><a id="reportlink" href="report"/, '<li><a href="/">Página simples (Tecnologias no Diabetes)</a></li>\n        <li><a id="reportlink" href="/report"'],
  [/href="profile" target="profileeditor"/, 'href="/profile" target="profileeditor"'],
  [/href="food" target="foodeditor"/, 'href="/food" target="foodeditor"'], [/href="admin" target="admintools"/, 'href="/admin" target="admintools"'], [/href="https:\/\/nightscout\.github\.io\/pages\/update-fork\/"/, 'href="/#mais"'], [/\s*<a id="clockconfiglink".*?<\/a>/s, '']]);
await pagina('reportindex.html', 'report.html', { type: 'report', title: 'Nightscout reporting' }, [semBusca, semManifesto, ligacao, fechar]);
await pagina('profileindex.html', 'profile.html', { type: 'profile', title: 'Profile Editor' }, [semBusca, semManifesto, ligacao, fechar]);
await pagina('foodindex.html', 'food.html', { type: 'food', title: 'Food Editor' }, [semBusca, semManifesto, ligacao, fechar]);
await pagina('adminindex.html', 'admin.html', { type: 'admin', title: 'Admin Tools' }, [semBusca, semManifesto, ligacao, fechar]);
for (const face of ['bgclock', 'clock-color', 'clock']) await pagina('clockviews/clock.html', `clock/${face}.html`, { face }, [semBusca, [/@import url\("\/\/fonts\.googleapis[^;]*;/, ''], [/<a href="\/" id="closeButton"/, '<a href="/completo" id="closeButton"'], [/<script src="\/bundle\/js\/bundle\.clock\.js">/, '<script src="/oficial.js"></script>\n  <script src="/bundle/js/bundle.clock.js">']]);
writeFileSync(join(destino, 'nightscout/LEIA-ME.txt'), `Página oficial do Nightscout ${versao} (https://github.com/nightscout/cgm-remote-monitor), licença AGPL-3.0.\nCopiada por scripts/montar-oficial.mjs. O programa (pasta bundle) não foi alterado.\nMudou apenas: a ligação com o servidor (oficial.js no lugar do Socket.IO), alguns endereços de menu, a retirada das fontes do Google e textos da tradução em português.\nNo servidor, src/nightscout traz sem alteração a leitura das variáveis e as regras de permissão do Nightscout.\nEste servidor não é o Nightscout oficial nem é mantido pela Nightscout Foundation. Código: https://github.com/RafaelBomfim128/nightscout-tnd\n`);
console.log('Página oficial', versao, 'montada em', destino);
