// Busca a versão nova do Nightscout e monta aqui. Uso: npm run nightscout            (a última versão estável)
//                                                   npm run nightscout -- 15.0.9  (uma versão específica)
//                                                   npm run nightscout -- conferir (só diz se há versão nova)
// A fonte é a imagem Docker oficial (nightscout/cgm-remote-monitor), que já vem montada pelos desenvolvedores.
// Só são baixadas as camadas do programa (uns 30 MB), cada uma conferida pelo SHA-256 que o Docker Hub publica.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const IMAGEM = 'nightscout/cgm-remote-monitor', raiz = resolve(import.meta.dirname, '..'), pedido = process.argv[2] ?? 'latest', marca = pedido === 'conferir' ? 'latest' : pedido.replace(/^v/, '');
const TIPOS = ['vnd.oci.image.index.v1', 'vnd.docker.distribution.manifest.list.v2', 'vnd.oci.image.manifest.v1', 'vnd.docker.distribution.manifest.v2'].map((t) => `application/${t}+json`).join(', ');
const versaoDe = (arq) => { try { return /'([\d.]+)'/.exec(readFileSync(arq, 'utf8'))[1]; } catch { return null; } }, atual = versaoDe(join(raiz, 'src/nightscout/versao.js'));

const { token } = await (await fetch(`https://auth.docker.io/token?service=registry.docker.io&scope=repository:${IMAGEM}:pull`)).json();
async function pegar(caminho, digest) {
  const r = await fetch(`https://registry-1.docker.io/v2/${IMAGEM}/${caminho}`, { headers: { authorization: 'Bearer ' + token, accept: TIPOS + ', */*' } });
  if (!r.ok) throw new Error(`O Docker Hub respondeu ${r.status} para ${caminho}.`);
  const b = Buffer.from(await r.arrayBuffer());
  if (digest && 'sha256:' + createHash('sha256').update(b).digest('hex') !== digest) throw new Error('Arquivo diferente do publicado: ' + caminho);
  return b;
}
const ler = async (...a) => JSON.parse(await pegar(...a));
const indice = await ler('manifests/' + marca), escolhido = indice.manifests?.find((m) => m.platform?.architecture === 'amd64');
const manifesto = escolhido ? await ler('manifests/' + escolhido.digest, escolhido.digest) : indice, config = await ler('blobs/' + manifesto.config.digest, manifesto.config.digest);

// Cada COPY do Dockerfile é uma camada. Interessam só as do programa.
let k = 0; const camadas = config.history.filter((h) => !h.empty_layer).map((h) => ({ ...manifesto.layers[k++], de: h.created_by })), QUERO = [/ package\.json /, / lib\/ /, / static\/ /, / views\/ /, / translations\/ /, /node_modules/];
const uteis = QUERO.map((q) => { const c = camadas.find((x) => /^COPY/.test(x.de) && q.test(x.de)); if (!c) throw new Error('A imagem mudou de formato: não achei a camada ' + q); return c; });

const pasta = join(raiz, '.cache/nightscout', marca), app = join(pasta, 'opt/app'); rmSync(pasta, { recursive: true, force: true }); mkdirSync(pasta, { recursive: true });
async function abrir(camada, ...so) {
  const arq = camada.digest.slice(7, 19) + '.tar.gz'; writeFileSync(join(pasta, arq), await pegar('blobs/' + camada.digest, camada.digest));
  const r = spawnSync('tar', ['-xzf', arq, ...so], { cwd: pasta }); rmSync(join(pasta, arq));
  if (r.status !== 0) throw new Error('Não consegui abrir uma camada: ' + r.stderr);
}
await abrir(uteis[0]);
const nova = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version;
console.log(`Aqui: Nightscout ${atual ?? 'nenhum'}. Publicado (${marca}): ${nova}.`);
if (pedido === 'conferir') { console.log(nova === atual ? 'Já está em dia.' : 'Há versão nova. Para atualizar: npm run nightscout'); rmSync(pasta, { recursive: true, force: true }); process.exit(0); }

await Promise.all(uteis.slice(1).map((c, i) => (i === uteis.length - 2 ? abrir(c, 'opt/app/node_modules/.cache', 'opt/app/node_modules/ejs', 'opt/app/node_modules/shiro-trie') : abrir(c))));
if (!existsSync(join(app, 'node_modules/.cache/_ns_cache/public/js/bundle.app.js'))) throw new Error('A imagem não trouxe a página montada.');
const r = spawnSync(process.execPath, [join(raiz, 'scripts/montar-oficial.mjs'), app], { stdio: 'inherit' }); if (r.status !== 0) process.exit(r.status);
rmSync(pasta, { recursive: true, force: true });

if (nova !== atual) { // versão nova do Nightscout = versão nova do nosso, para as pessoas receberem o aviso
  const pk = join(raiz, 'package.json'), ix = join(raiz, 'src/index.js'), t = readFileSync(pk, 'utf8'), velha = JSON.parse(t).version, [a, b, c] = velha.split('.'), prox = `${a}.${b}.${+c + 1}`;
  writeFileSync(pk, t.replace(`"version": "${velha}"`, `"version": "${prox}"`)); writeFileSync(ix, readFileSync(ix, 'utf8').replace(`VERSAO = '${velha}'`, `VERSAO = '${prox}'`));
  console.log(`Nossa versão: ${velha} → ${prox}.`);
}
console.log('\nAgora:\n  1. npm test             (confere se nada quebrou)\n  2. npm run publicar     (atualiza o Nightscout de teste; abra /completo e olhe)\n  3. npm run criador      (libera para todos: quem já tem vê "Há uma versão nova" e toca em Atualizar)');
