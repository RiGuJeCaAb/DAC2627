# Serviço de hash da APP DAC2627 (Ficha 04 · Revisão)

Aplicação Node.js sem dependências que calcula e verifica hashes de passwords com **PBKDF2-HMAC-SHA256**, 600 000 iterações (o valor da OWASP para este algoritmo) e um salt aleatório de 16 bytes por password. A comparação é feita em tempo constante (`crypto.timingSafeEqual`), para o tempo de resposta não revelar quantos bytes coincidem.

| Rota | Corpo | Resposta |
|---|---|---|
| `POST /api/hash` | `{"password"}` | `{"algoritmo", "iteracoes", "salt", "hash"}` |
| `POST /api/verificar` | `{"password", "salt", "hash", "iteracoes"}` | `{"valido": true \| false}` |
| `POST /api/ler-ficha` | bytes do ficheiro com o nome em `x-nome-ficheiro` (ou `?nome=`), ou `{"nome", "conteudo"}` em base64 | `{"lido", "formato", "sha256", "tamanho", "campos", "em_falta", "avisos"}` |
| `GET /api/estado` | — | `{"estado": "ok"}`, sem chave |

As três primeiras exigem o cabeçalho `x-api-key` igual à definição `DAC_CHAVE_API` da aplicação web. A chave não está no código nem no repositório: foi gerada na Cloud Shell (`openssl rand -hex 32`) e está na definição da aplicação web, na ligação do conector personalizado `DAC2627-ServicoHash` e, para a DACEventReq, numa variável de ambiente da solução. As respostas e os registos nunca contêm a password.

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
zip -q ~/s.zip package.json server.js pbkdf2.js zip.js ficha.js ficha_fio.js
az webapp deploy -g $RG -n $APP --src-path ~/s.zip --type zip
curl -s https://$APP.azurewebsites.net/api/estado
```

## Testes

```bash
npm test          # 48 testes: 8 do hash (vetor do RFC 7914, salts, validações, 401, ponta a ponta) e 40 da leitura de fichas
node gerar_hash.js   # hash e salt de uma password, lida sem eco, para criar o primeiro Admin à mão
node gerar_fichas.js # volta a gerar as fichas modelo em fichas/
```

## Leitura da ficha de pedido (DACEventReq)

Na app DACEventReq o cliente pode preencher os dados na própria app ou descarregar a «Ficha de pedido GesEventos», preenchê-la no computador e juntá-la ao pedido. Neste segundo caso, o fluxo grava o ficheiro no SharePoint e envia-o a `POST /api/ler-ficha`, que devolve os campos para a app mostrar só para leitura. As fichas que a app oferece estão no repositório DACEventReq, em `construcao/sharepoint/modelos`. As de `fichas/` (XLSX, DOCX, ODT e PDF preenchível) servem os testes e são geradas por `gerar_fichas.js`, sem dependências, como o resto do serviço.

**Campos.** `tipo_pedido`, `recurso`, `data`, `hora_inicio` e `hora_fim` são obrigatórios. `pessoas`, `equipamento_extra`, `observacoes` e `contacto` são opcionais. A data sai em ISO (`2026-12-22`) e as horas em `HH:MM`. `lido` só é `true` quando não falta nenhum obrigatório e não há avisos (data impossível, fim antes do início, tipo desconhecido).

| Formato | Como é lido |
|---|---|
| XLSX, ODS | Primeira folha, duas colunas Campo e Valor. Datas e horas do Excel e do Calc são convertidas. |
| DOCX, ODT | Tabela de duas colunas, linhas «Campo: valor» ou, no Word, controlos de conteúdo etiquetados com o nome do campo. As linhas fora da tabela só contam para os campos que a tabela não tem, e as dicas de «Como preencher» nunca contam como respostas. |
| PDF | Campos de formulário com o nome canónico (`tipo_pedido`, `recurso`…), também dentro de fluxos de objetos comprimidos. Se o PDF foi gravado por acrescento, como faz o Firefox, vale a última versão de cada campo. Campos planos de texto, como os da ficha modelo: hierarquias com `/Kids` e listas de escolha múltipla não são lidas (a confirmar com PDF gravados pelo Acrobat na prova de conceito). |
| CSV, TXT, EML, MSG | Linhas «Campo: valor» ou «campo;valor». No EML lê a parte `text/plain`, em quoted-printable ou base64. No MSG do Outlook lê o corpo de texto da mensagem (ficheiro composto OLE). |
| JPG, PNG, GIF, TIFF, HEIC, WEBP, JXL, DOC, RTF, PPTX, ODP | Sem leitura automática: responde 415 e o gestor lê o pedido. |

**Respostas de erro.** 400 corpo inválido, 401 chave em falta, 413 ficheiro acima de 20 MB (decimais, como o controlo de anexos), 415 formato sem leitura, 503 já há uma ficha a ser lida e outra à espera (com `Retry-After: 5`, a política de repetição da ação HTTP volta a tentar), 422 ficheiro danificado, protegido por palavra-passe, que descomprimido passa 60 MB (defesa contra bombas ZIP), que demora mais de 20 segundos a ler ou que precisa de demasiada memória. Cada ficha é lida num fio à parte (`ficha_fio.js`), para um ficheiro demorado não parar a confirmação das palavras-passe.

**Porque a ação HTTP e não o conector personalizado.** Um conector personalizado aceita no máximo 3 182 218 bytes por pedido ([Microsoft Learn, perguntas frequentes dos conectores personalizados](https://learn.microsoft.com/connectors/custom-connectors/faq)), e um ficheiro de 20 MB em base64 ocupa cerca de 26,7 MB. Por isso o fluxo chama esta rota com a ação HTTP, cujo limite é 100 MB por mensagem ([Microsoft Learn, limites dos fluxos](https://learn.microsoft.com/power-automate/limits-and-config#message-size)). As duas são premium: a licença que já corre o conector do hash cobre também a ação HTTP. A chave vai no cabeçalho `x-api-key` a partir de uma variável de ambiente do tipo segredo ou de uma entrada segura, com as entradas da ação marcadas como seguras, para não aparecer no histórico.

```text
Ação HTTP (recomendada: corpo binário, sem os 33 % do base64)
  Método:     POST
  URI:        https://<aplicação>.azurewebsites.net/api/ler-ficha
  Cabeçalhos: Content-Type: application/octet-stream
              x-nome-ficheiro: @{encodeUriComponent(triggerBody()?['nome'])}
              x-api-key: <segredo>
  Corpo:      @{body('Obter_conteúdo_do_ficheiro')}
```

A forma JSON continua aceite (útil em testes): `Content-Type: application/json` e corpo `{ "nome": "...", "conteudo": "<base64>" }`.

**No F1.** O plano gratuito tem 60 minutos de CPU por dia e 1 GB de memória ([Microsoft Learn, limites do App Service](https://learn.microsoft.com/azure/azure-resource-manager/management/azure-subscription-service-limits#azure-app-service-limits)). Uma ficha normal lê-se em milissegundos. Num ensaio local, com uma leitura de cada vez, um PDF de 15 a 19 MB em binário leu-se em menos de 1 segundo e o pico do processo ficou entre 146 MB (fotografia JPEG) e 202 MB (imagens sem perdas). O F1 é mais lento. A prova de conceito deve medir o tempo e a memória com os ficheiros de ensaio de 1, 5, 10, 19,5 e 20 MB.
