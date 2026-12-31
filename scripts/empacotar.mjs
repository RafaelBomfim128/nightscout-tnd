// Prepara o pacote que o criador instala na conta de cada pessoa. Uso: npm run empacotar
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';

const raiz = resolve(import.meta.dirname, '..'), publico = join(raiz, 'public'), saida = join(raiz, 'criador/public'), pacote = join(saida, 'pacote');
const versao = JSON.parse(readFileSync(join(raiz, 'package.json'), 'utf8')).version;
const TIPOS = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', json: 'application/json', webmanifest: 'application/manifest+json', txt: 'text/plain; charset=utf-8', xml: 'application/xml', png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon', mp3: 'audio/mpeg', ogg: 'audio/ogg', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', eot: 'application/vnd.ms-fontobject' };
const LIMITE = 'tnd-nuvem-pacote-7f3a';

rmSync(pacote, { recursive: true, force: true }); mkdirSync(join(pacote, 'p'), { recursive: true });
const arquivos = readdirSync(publico, { recursive: true }).map((a) => join(publico, a)).filter((a) => statSync(a).isFile());
const lista = {}, tamanhos = {}, partes = new Map();
for (const a of arquivos) {
  const ext = extname(a).slice(1).toLowerCase(), bytes = readFileSync(a), b64 = bytes.toString('base64'), hash = createHash('sha256').update(b64 + ext).digest('hex').slice(0, 32);
  if (!TIPOS[ext]) throw new Error('Tipo de arquivo desconhecido: ' + a);
  lista['/' + relative(publico, a).replaceAll('\\', '/')] = { hash, size: bytes.length };
  // Cada parte já fica no formato de envio da Cloudflare: o criador só repassa, sem gastar processamento.
  const parte = Buffer.from(`--${LIMITE}\r\nContent-Disposition: form-data; name="${hash}"; filename="${hash}"\r\nContent-Type: ${TIPOS[ext]}\r\n\r\n${b64}\r\n`);
  partes.set(hash, parte); tamanhos[hash] = parte.length;
}
// No plano grátis, cada pedido ao criador faz no máximo 50 chamadas, e cada arquivo lido é uma. A Cloudflare pode pedir
// todos de uma vez: os maiores ficam soltos e os pequenos vão juntos em um arquivo só.
const SOLTOS = 25, juntos = {}, pedacos = []; let onde = 0;
[...partes].sort((a, b) => b[1].length - a[1].length).forEach(([hash, parte], i) => { if (i < SOLTOS) writeFileSync(join(pacote, 'p', hash + '.txt'), parte); else { juntos[hash] = onde; onde += parte.length; pedacos.push(parte); } });
writeFileSync(join(pacote, 'juntos.txt'), Buffer.concat(pedacos));
const r = await build({ entryPoints: [join(raiz, 'src/index.js')], bundle: true, format: 'esm', write: false, minify: false, external: ['cloudflare:workers'] });
writeFileSync(join(pacote, 'programa.txt'), r.outputFiles[0].text);
writeFileSync(join(pacote, 'pacote.json'), JSON.stringify({ versao, limite: LIMITE, lista, tamanhos, juntos }));
writeFileSync(join(saida, 'versao.json'), JSON.stringify({ versao, nightscout: /'([\d.]+)'/.exec(readFileSync(join(raiz, 'src/nightscout/versao.js'), 'utf8'))[1] }) + '\n');
for (const a of ['logo.webp', 'favicon.png', 'apple-touch-icon.png', 'atkinson-next-latin-wght.woff2', 'nunito-latin-wght.woff2']) cpSync(join(publico, a), join(saida, a));
console.log(`Pacote ${versao}: ${arquivos.length} arquivos, ${(arquivos.reduce((s, a) => s + statSync(a).size, 0) / 1048576).toFixed(1)} MB; programa de ${(r.outputFiles[0].text.length / 1024).toFixed(0)} KB`);
