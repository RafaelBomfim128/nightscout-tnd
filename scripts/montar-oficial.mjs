// Copia a página oficial do Nightscout para public/, já montada.
// Uso: node scripts/montar-oficial.mjs <pasta do cgm-remote-monitor com "npm ci" e webpack já rodados>
// O programa oficial (bundle) entra sem alteração. Só mudam os arquivos HTML e os endereços de fontes.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const origem = resolve(process.argv[2] ?? ''), destino = resolve(import.meta.dirname, '../public');
const pacotes = join(origem, 'node_modules/.cache/_ns_cache/public/js');
if (!existsSync(join(pacotes, 'bundle.app.js'))) throw new Error('Não achei o bundle.app.js. Rode o webpack do Nightscout antes.');
const ejs = createRequire(join(origem, 'package.json'))('ejs'), versao = JSON.parse(readFileSync(join(origem, 'package.json'), 'utf8')).version;

for (const p of ['bundle', 'css', 'images', 'audio', 'glyphs', 'font', 'translations', 'js', 'report', 'clock', 'nightscout']) rmSync(join(destino, p), { recursive: true, force: true });
for (const p of ['css', 'images', 'audio', 'glyphs', 'font', 'report']) cpSync(join(origem, 'static', p), join(destino, p), { recursive: true });
cpSync(join(origem, 'translations'), join(destino, 'translations'), { recursive: true });
mkdirSync(join(destino, 'bundle/js'), { recursive: true });
for (const a of ['bundle.app.js', 'bundle.app.js.LICENSE.txt', 'bundle.clock.js', 'bundle.clock.js.LICENSE.txt']) cpSync(join(pacotes, a), join(destino, 'bundle/js', a));
mkdirSync(join(destino, 'js')); for (const a of ['client.js', 'reportinit.js', 'profileinit.js']) cpSync(join(origem, 'static/js', a), join(destino, 'js', a));
mkdirSync(join(destino, 'nightscout')); cpSync(join(origem, 'LICENSE'), join(destino, 'nightscout/LICENSE.txt')); cpSync(join(origem, 'COPYRIGHT'), join(destino, 'nightscout/COPYRIGHT.txt'));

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
const semBusca = [/<head>/, '<head>\n  <meta name="robots" content="noindex">'], ligacao = [/<script src="\/?socket\.io\/socket\.io\.js"><\/script>/, '<script src="/oficial.js"></script>'], fechar = [/<a href="\/" class="closeButton/, '<a href="/completo" class="closeButton'];
await pagina('index.html', 'completo.html', { type: 'index' }, [semBusca, ligacao,
  [/<script>\s*if \('serviceWorker' in navigator\)[\s\S]*?<\/script>/, ''], [/\s*<link rel="manifest"[^>]*>/, ''],
  [/<li><a id="reportlink" href="report"/, '<li><a href="/">Página simples (Tecnologias no Diabetes)</a></li>\n        <li><a id="reportlink" href="/report"'],
  [/href="profile" target="profileeditor"/, 'href="/profile" target="profileeditor"'],
  [/\s*<li class="needsadminaccess foodcontrol">.*?<\/li>/s, ''], [/\s*<li class="needsadminaccess"><a id="admintoolslink".*?<\/li>/s, ''], [/\s*<a id="clockconfiglink".*?<\/a>/s, '']]);
await pagina('reportindex.html', 'report.html', { type: 'report', title: 'Nightscout reporting' }, [semBusca, ligacao, fechar]);
await pagina('profileindex.html', 'profile.html', { type: 'profile', title: 'Profile Editor' }, [semBusca, ligacao, fechar]);
for (const face of ['bgclock', 'clock-color', 'clock']) await pagina('clockviews/clock.html', `clock/${face}.html`, { face }, [semBusca, [/@import url\("\/\/fonts\.googleapis[^;]*;/, ''], [/<a href="\/" id="closeButton"/, '<a href="/completo" id="closeButton"'], [/<script src="\/bundle\/js\/bundle\.clock\.js">/, '<script src="/oficial.js"></script>\n  <script src="/bundle/js/bundle.clock.js">']]);
writeFileSync(join(destino, 'nightscout/LEIA-ME.txt'), `Página oficial do Nightscout ${versao} (https://github.com/nightscout/cgm-remote-monitor), licença AGPL-3.0.\nCopiada por scripts/montar-oficial.mjs. O programa (pasta bundle) não foi alterado.\nMudou apenas: a ligação com o servidor (oficial.js no lugar do Socket.IO), alguns itens de menu e a retirada das fontes do Google.\nEste servidor não é o Nightscout oficial nem é mantido pela Nightscout Foundation.\n`);
console.log('Página oficial', versao, 'montada em', destino);
