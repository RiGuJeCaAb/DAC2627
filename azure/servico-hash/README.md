# Serviço de hash da APP DAC2627 (Ficha 04 · Revisão)

Aplicação Node.js sem dependências que calcula e verifica hashes de passwords com **PBKDF2-HMAC-SHA256**, 600 000 iterações (o valor da OWASP para este algoritmo) e um salt aleatório de 16 bytes por password. A comparação é feita em tempo constante (`crypto.timingSafeEqual`), para o tempo de resposta não revelar quantos bytes coincidem.

| Rota | Corpo | Resposta |
|---|---|---|
| `POST /api/hash` | `{"password"}` | `{"algoritmo", "iteracoes", "salt", "hash"}` |
| `POST /api/verificar` | `{"password", "salt", "hash", "iteracoes"}` | `{"valido": true \| false}` |
| `POST /api/ler-ficha` | bytes do ficheiro (até 20 MB), nome em `x-nome-ficheiro` ou `?nome=` | `{"nome", "formato", "tamanho", "sha256", "lido", "campos", "outros", "avisos"}` |
| `GET /api/estado` | — | `{"estado": "ok"}`, sem chave |

As três primeiras exigem o cabeçalho `x-api-key` igual à definição `DAC_CHAVE_API` da aplicação web. A chave não está no código nem no repositório: foi gerada na Cloud Shell (`openssl rand -hex 32`) e está só na definição da aplicação web e na ligação do conector personalizado `DAC2627-ServicoHash`. As respostas e os registos nunca contêm a password.

## Leitura da Ficha de pedido (APP DACEventReq)

`POST /api/ler-ficha` recebe o ficheiro carregado pelo cliente e devolve os campos da «Ficha de pedido», para a app não pedir ao cliente que escreva os dados. É chamado pelo fluxo do Power Automate com a ação **HTTP** (corpo `base64ToBinary(...)`, `Content-Type: application/octet-stream`, cabeçalhos `x-api-key` e `x-nome-ficheiro` com o nome codificado por `encodeUriComponent`). Não pelo conector personalizado, que só aceita cerca de 3 MB por pedido.

| Formato | Como é lido |
|---|---|
| DOCX, ODT | tabela de duas colunas (rótulo, valor) e parágrafos «Campo: valor» |
| XLSX | primeira folha, colunas A e B (alternativa ao conector Excel Online) |
| PDF | campos do formulário preenchível (AcroForm), incluindo fluxos de objetos comprimidos |
| TXT, CSV | linhas «Campo: valor» ou duas colunas separadas por `;`, `,` ou tabulação |
| EML, MSG | corpo de texto da mensagem, com as mesmas regras do TXT |
| imagens, PDF digitalizado, DOC, RTF, PPTX, ODS, ODP | não são lidos: `lido = false` e um aviso para o gestor ler o pedido |

Campos normalizados: `cliente`, `nif`, `contacto`, `email`, `telefone`, `tipoPedido`, `recursos`, `equipamentos`, `data`, `inicio`, `fim`, `participantes`, `observacoes`. Rótulos desconhecidos vão para `outros`. Os `avisos` dizem o que falta (cliente, data, recursos), se o NIF falha o dígito de controlo e se o e-mail não parece válido. Respostas de erro: 400 sem nome ou vazio, 401 sem chave, 413 acima de 20 MB (unidades SI, como o controlo de anexos), 415 tipo não admitido. A descompressão de ZIP e PDF tem um teto de 50 MB por entrada, contra ficheiros-bomba. O conteúdo do ficheiro nunca vai para os registos, só o formato, o tamanho e o número de campos.

## Onde está

Azure App Service `dac2627-hash-2060`, grupo de recursos `rg-dac2627`, plano `plan-dac2627` (Linux, **F1 gratuito**), região `spaincentral`, Node 22, só HTTPS, TLS 1.2 no mínimo, FTP desligado.

**Porque não uma Azure Function.** A subscrição «Azure para Estudantes Iniciante» só autoriza alguns fornecedores de recursos (`Microsoft.Web` sim, `Microsoft.Storage` não), e qualquer Function App precisa de uma conta de armazenamento. A política da subscrição também limita as regiões a `spaincentral`, `swedencentral`, `norwayeast`, `germanywestcentral` e `francecentral`. O App Service é PaaS (a plataforma corre a aplicação web), a Function seria FaaS (a plataforma corre a função a pedido). Para este serviço o resultado é o mesmo. O F1 tem 60 minutos de CPU por dia e adormece sem uso: a primeira chamada depois de uma pausa demora alguns segundos.

## Publicar (Cloud Shell, Bash)

```bash
RG=rg-dac2627; LOC=spaincentral; APP=dac2627-hash-$RANDOM
az provider register -n Microsoft.Web --wait
az group create -n $RG -l $LOC -o none
az appservice plan create -g $RG -n plan-dac2627 --sku F1 --is-linux -l $LOC -o none
az webapp create -g $RG -p plan-dac2627 -n $APP --runtime "NODE:22-lts" -o none
az webapp update -g $RG -n $APP --https-only true -o none
az webapp config set -g $RG -n $APP --ftps-state Disabled --min-tls-version 1.2 -o none
az webapp config appsettings set -g $RG -n $APP --settings DAC_CHAVE_API=$(openssl rand -hex 32) -o none
git clone --depth 1 https://github.com/RiGuJeCaAb/DAC2627.git && cd DAC2627/azure/servico-hash
zip -q ~/s.zip package.json server.js pbkdf2.js leitura.js
az webapp deploy -g $RG -n $APP --src-path ~/s.zip --type zip
curl -s https://$APP.azurewebsites.net/api/estado
```

## Testes

```bash
npm test          # 25 testes: hash (vetor do RFC 7914, salts, validações, 401, ponta a ponta) e leitura de fichas (DOCX, ODT, XLSX, PDF, TXT, CSV, EML, MSG, erros)
node gerar_hash.js   # hash e salt de uma password, lida sem eco, para criar o primeiro Admin à mão
```
