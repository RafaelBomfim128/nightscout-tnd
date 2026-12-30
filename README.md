# TnD Nuvem (protótipo)

Servidor compatível com a API v1 do Nightscout, feito para caber no plano gratuito da Cloudflare. Ainda em teste: não divulgar.

## Por que gasta pouco
Cada envio muda uma única linha do banco: o bloco do dia (`src/nuvem.js`). Não há índices, e a página aberta recebe as leituras sem gravar nada.

## O que já faz
- Glicemias, tratamentos, status do celular e perfil (API v1), `/pebble` e `/api/v2/properties`.
- Página própria com quatro telas: Agora, Relatórios (com PDF), Anotações e Mais (cota, ligar aplicativos, ajustes).
- Página oficial do Nightscout 15.0.9 em `/completo`, com relatórios, perfil e relógios. O programa dela não foi alterado: `public/oficial.js` entra no lugar do Socket.IO e recebe só as novidades, sem gravar nada no banco.
- Aviso claro quando a cota acaba. A senha é conferida sem usar o banco, então cota estourada não vira "senha incorreta".

## O que ainda não faz
- API v3 e Socket.IO (AAPS, Loop, Trio), alarmes com a página fechada, importar histórico, apagar glicemias, senhas só de leitura.
- O contador é aproximado e vale só para este Nightscout. A cota da Cloudflare é da conta inteira.

## Comandos
| Comando | O que faz |
| --- | --- |
| `npm test` | Testes locais, com dados inventados |
| `npm run dev` | Liga só neste computador |
| `npm run publicar` | Publica na conta Cloudflare conectada |

A senha nunca fica em arquivo: `npx wrangler secret put API_SECRET` (12 letras e números ou mais). Para ver o aviso de cota sem estourar: `npx wrangler dev --var SIMULAR_COTA:sim`.

## Atualizar a página oficial
1. Baixe a versão desejada de https://github.com/nightscout/cgm-remote-monitor, rode `npm ci --ignore-scripts` e `npx webpack --mode production --config webpack/webpack.config.js`.
2. Rode `node scripts/montar-oficial.mjs <pasta baixada>`. Se o HTML original mudou, o montador avisa onde.
3. Rode `npm test` e confira as telas.

## Licença da página oficial
O Nightscout usa a licença AGPL-3.0 (`public/nightscout/`). Antes de liberar para outras pessoas, o código deste projeto precisa ficar público, com os créditos.
