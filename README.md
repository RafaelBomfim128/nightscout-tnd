# Nightscout TnD

Nightscout gratuito para as famílias do [Tecnologias no Diabetes](https://tecnologiasnodiabetes.com.br). Cada pessoa instala na própria conta da Cloudflare, sem cartão, e o servidor é feito para caber com folga no plano gratuito.

> **Em teste.** Ainda não use como única forma de acompanhar a glicemia. Confira sempre no aparelho ou no aplicativo do sensor. Este programa não é um dispositivo médico, não orienta tratamento e não é mantido pela Nightscout Foundation.

## Por que gasta pouco
Cada envio muda uma única linha do banco: o bloco do dia (`src/nuvem.js`). Não há índices, e a página aberta recebe as leituras sem gravar nada.

## O que já faz
- Glicemias, tratamentos, status do celular e perfil (API v1), `/pebble` e `/api/v2/properties`.
- Página própria com quatro telas: Agora, Relatórios (com PDF), Anotações e Mais (cota, ligar aplicativos, ajustes).
- Relatórios de 24 h a 90 dias ou nas datas escolhidas: resumo em frases, comparação com o período anterior, baixas e altas, padrão do dia (5% a 95%, como no relatório AGP) e curva de cada dia. O mais pesado lê menos de 400 linhas do banco e não grava nada.
- Página oficial do Nightscout em `/completo`, com plugins, relatórios, perfil, alimentos, relógios e administração (`/admin`: tokens, papéis e limpeza do banco). O programa dela não foi alterado: `public/oficial.js` entra no lugar do Socket.IO e recebe só as novidades, sem gravar nada no banco.
- Aviso claro quando a cota acaba. A senha é conferida sem usar o banco, então cota estourada não vira "senha incorreta".

## O que ainda não faz
- API v3 e Socket.IO (AAPS, Loop, Trio), alarmes com a página fechada, importar histórico, e tudo o que depende de um servidor ligado o tempo todo (Pushover, IFTTT, Alexa, Dexcom Share).
- O contador é aproximado e vale só para este Nightscout. A cota da Cloudflare é da conta inteira.

## Comandos
| Comando | O que faz |
| --- | --- |
| `npm test` | Testes locais, com dados inventados (rode `npm run empacotar` antes) |
| `npm run dev` | Liga só neste computador |
| `npm run publicar` | Publica na conta Cloudflare conectada |
| `npm run empacotar` | Prepara o pacote que o criador instala |
| `npm run criador` | Prepara o pacote e publica o criador |
| `npm run nightscout` | Traz a versão mais nova do Nightscout oficial |
| `npm run nightscout -- conferir` | Só diz se há versão nova |
| `npm run segredo` | Grava o segredo do criador (o comando pergunta o valor) |

A senha nunca fica em arquivo: `npx wrangler secret put API_SECRET` (12 letras e números ou mais). Para ver o aviso de cota sem estourar: `npx wrangler dev --var SIMULAR_COTA:sim`.

## Criador (`criador/`)
A pessoa entra com a Cloudflare, autoriza, escolhe nome e senha, e o programa é instalado na conta **dela**. O criador não tem banco e não guarda nada: a autorização fica em um cookie cifrado por até 1 hora e é cancelada no fim. A página manda só o SHA-1 da senha (`API_SECRET_HASH`).

No plano grátis, cada pedido a um Worker faz no máximo 50 chamadas, e ler um arquivo do pacote conta como uma. Por isso `empacotar.mjs` junta os arquivos pequenos em `juntos.txt`. O teste do criador imita esse limite.

Para ligar, crie um OAuth client na Cloudflare (Manage account › OAuth clients), com o endereço de retorno `<endereço do criador>/api/volta` e a permissão **Workers › Admin** (`workers-scripts.admin`, a única que permite criar um programa novo). O Client ID vai em `criador/wrangler.jsonc`; o segredo, com `npm run segredo`, que pergunta o valor (nunca escreva o segredo no próprio comando). Para trocar o segredo: nos três pontinhos do cadastro, **Manage secrets › Generate new secret**; grave o novo e só depois apague o antigo. Enquanto for privado, só os membros daquela conta conseguem autorizar. Para abrir a outras pessoas, a Cloudflare exige verificar o domínio (TXT no DNS), e isso não pode ser desfeito.

Ao mudar o programa: suba a versão no `package.json` **e** em `src/index.js`, rode `npm test` e `npm run criador`. Quem já instalou vê o aviso "Há uma versão nova" na tela Mais.

## Quando sai uma versão nova do Nightscout
1. `npm run nightscout`: baixa da imagem Docker oficial (`nightscout/cgm-remote-monitor`) só as camadas do programa, confere o SHA-256 de cada uma, monta a página e sobe a nossa versão. Se o HTML original mudou, ele para e diz onde.
2. `npm test` e `npm run publicar`: confira `/completo` e `/admin` no Nightscout de teste.
3. `npm run criador`: libera para todos. Quem já tem vê "Há uma versão nova" na tela Mais e toca em **Atualizar**; as glicemias e a senha continuam.

O programa oficial entra sem alteração. `scripts/traducao-br.json` corrige erros da tradução em português e completa a página de administração. `src/nightscout/` traz, também sem alteração, o arquivo que lê as variáveis e o que confere permissões.

## Variáveis
Valem os mesmos nomes do Nightscout (`BG_HIGH`, `BG_LOW`, `ENABLE`, `SHOW_PLUGINS`, `AUTH_DEFAULT_ROLES`, `CUSTOM_TITLE`...). O padrão está em `src/oficial.js`. Para mudar, crie a variável em Workers › o seu Nightscout › Settings › Variables. O criador mantém as variáveis ao atualizar. Os limites e o nome salvos na tela Mais valem mais que as variáveis.

## Licença e créditos
Licença [AGPL-3.0](LICENSE), a mesma do Nightscout: quem usa, muda ou oferece este programa a outras pessoas precisa deixar o código aberto.

- A página completa e as peças em `src/nightscout/` são do [Nightscout](https://github.com/nightscout/cgm-remote-monitor), de seus colaboradores (`public/nightscout/`).
- As regras de permissão usam o [shiro-trie](https://github.com/entrecode/shiro-trie), licença MIT, © entrecode GmbH.
- O servidor, a página própria e o criador são do Tecnologias no Diabetes, projeto voluntário e gratuito.
