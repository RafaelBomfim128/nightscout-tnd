# TnD Nuvem (protótipo)

Servidor compatível com a API v1 do Nightscout, feito para caber no plano gratuito da Cloudflare. Ainda em teste: não divulgar.

## Por que gasta pouco
Cada envio muda uma única linha do banco: o bloco do dia (`src/nuvem.js`). Não há índices, e a página aberta recebe as leituras sem gravar nada.

## O que já faz
- Glicemias, tratamentos, status do celular e perfil (API v1), `/pebble` e `/api/v2/properties`.
- Página própria com quatro telas: Agora, Relatórios (com PDF), Anotações e Mais (cota, ligar aplicativos, ajustes).
- Aviso claro quando a cota acaba. A senha é conferida sem usar o banco, então cota estourada não vira "senha incorreta".

## O que ainda não faz
- Página oficial do Nightscout, API v3 e Socket.IO (AAPS, Loop, Trio), alarmes, importar histórico, apagar glicemias, senhas só de leitura.
- O contador é aproximado e vale só para este Nightscout. A cota da Cloudflare é da conta inteira.

## Comandos
| Comando | O que faz |
| --- | --- |
| `npm test` | Testes locais, com dados inventados |
| `npm run dev` | Liga só neste computador |
| `npm run publicar` | Publica na conta Cloudflare conectada |

A senha nunca fica em arquivo: `npx wrangler secret put API_SECRET` (12 letras e números ou mais). Para ver o aviso de cota sem estourar: `npx wrangler dev --var SIMULAR_COTA:sim`.
