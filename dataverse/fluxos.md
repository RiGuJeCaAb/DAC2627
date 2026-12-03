# Fluxos Power Automate da Ficha 04 · Melhoramento

Três fluxos de cloud na solução DAC2627 (o terceiro passou a `DAC2627_Pedido_Notificar` na v1.6.0), criados a 20/11/2026 por `dataverse/melhoramento_fluxos.js` (Web API, com o separador aberto na organização). As referências de ligação também são da solução: `dac_dac2627dataverse` (Microsoft Dataverse) e `dac_dac2627outlook` (Office 365 Outlook). A definição completa de cada fluxo fica em `solution/Workflows/` depois de `dac sincronizar`.

## DAC2627_Pedido_Classificar (automatizado)

- Gatilho: Dataverse *When a row is added, modified or deleted*, tabela Pedido, tipo de alteração **Added or Modified**, âmbito **Organization**, colunas vigiadas `dac_valor`. A lista de colunas só vale para as alterações, por isso a criação dispara sempre e uma edição só dispara quando o pedido traz o Valor.
- `Ja_processado_com_este_valor`: se Processado = Sim e ValorProcessado = Valor, termina sem fazer nada. É o teste de idempotência, porque o gatilho dispara mesmo quando o valor enviado é igual ao guardado (o formulário da Ficha 04 envia o Valor ao guardar).
- `Tentar` (âmbito): sem Valor, marca **Erro** com «Dados inválidos». Com Valor, compara `float(Valor)` com a variável de ambiente `dac_LimiteRevisao`: estritamente superior dá **Revisão** (e Decisao = Aguarda decisão), igual ou inferior dá **Automático**. Em todos os ramos escreve Processado = Sim, DataProcessamento = `utcNow()`, ObservacoesProcessamento, IdExecucao = `workflow()?['run']?['name']` e ValorProcessado.
- `Tratar_erro` (âmbito, corre depois de `Tentar` falhar ou expirar): marca **Erro** com «Falha técnica» e o identificador da execução, e termina a execução como falhada, para ficar visível no histórico.
- O fluxo escreve na própria linha que o disparou mas não volta a disparar, porque nunca escreve no Valor.

## DAC2627_Pedido_Reprocessar (instantâneo, chamado pela app)

- Gatilho: Power Apps (V2), entrada de texto `PedidoId` (o GUID do pedido).
- `Validar_e_ler` (âmbito): lê o pedido e repõe Tratamento = Por processar, Processado = Não, ValorProcessado e Decisao vazios, e volta a escrever o Valor que lá estava. É essa escrita que dispara o Classificar.
- Responde logo à app, com `resultado` ("ok" ou "erro") e `mensagem`, muito abaixo do limite de 120 s de uma chamada síncrona. Um GUID que não existe cai no ramo de erro.
- Na app: `DAC2627_Pedido_Reprocessar.Run(Text(locL4cPedido.Pedido))`, no botão Reprocessar do `scrL4Melhoramento`.

## DAC2627_Pedido_Notificar (automatizado, desde a v1.6.0)

Até à v1.5.0 chamava-se `DAC2627_Pedido_Aprovar` e pedia a decisão por email com os botões Aprovar e Rejeitar (Office 365 Outlook, *Send email with options*), porque a política de dados do tenant («Advanced Connector Policy») bloqueia o conector Aprovações (`shared_approvals`, `BlockedConnector`). Na v1.6.0 o mesmo fluxo (o mesmo identificador) passou a só avisar, e a decisão faz-se na app, com perfis.

- Gatilho: Dataverse, tipo **Modified**, âmbito Organization, coluna vigiada `dac_decisao`, filtro de linhas `dac_tratamento eq 774300002` (Revisão).
- `Conforme_a_decisao` (Switch): **Aguarda decisão** avisa os Gestores ativos, **Proposta: aprovar** e **Proposta: rejeitar** avisam os Admins ativos, e a decisão final (**Aprovado** ou **Rejeitado**) avisa quem registou o pedido (Registado por) ou, se o pedido não veio do ecrã de revisão, quem o criou.
- Os destinatários vêm da tabela Utilizador (perfil e Ativo). Cada email leva a ligação à app, lida da variável de ambiente `dac_LigacaoApp`.
- O Reprocessar repõe o pedido em Por processar e apaga a Decisão: com Tratamento diferente de Revisão o filtro não deixa o fluxo correr. Quando o Classificar volta a pôr o pedido em Revisão, os Gestores recebem um aviso novo.

# Fluxos da Ficha 04 · Revisão (v1.6.0)

Criados a 20/11/2026 por `dataverse/revisao_fluxos.js`. Os três primeiros têm o gatilho Power Apps (V2) e respondem à app com o mesmo esquema: `resultado` ("ok" ou "erro"), `mensagem`, `token`, `nome`, `perfil`, `utilizadorid` e `clienteid`. O gatilho e as ações que tocam em passwords, hashes ou testemunhos têm as entradas e saídas protegidas (*secure inputs/outputs*), e o histórico de execuções mostra-as ocultas.

**Exportação da solução (23/11/2026).** A primeira exportação falhou com «Exporting connection reference dac_dac2627servicohash for a custom connector requires the custom connector to be added to a dataverse solution», com o conector já na solução. A referência de ligação, criada pela Web API, tinha vazia a pesquisa `customconnectorid` para o registo do conector, que o portal preenche e a exportação usa. O conector foi recriado pelo portal, dentro da solução (identificador `shared_dac-5Fdac2627-2Dservicohash-5F8e4ce826bfe060bc`, ligação nova criada pelo utilizador), e a pesquisa foi preenchida. Desde então o `revisao_fluxos.js` preenche-a sempre. A exportação de teste pela Web API passou (499 KB, seis fluxos, dois conectores).

O serviço de hash é chamado pelo conector personalizado **DAC2627-ServicoHash** (`connector/servico_hash.swagger.json`, operações `GerarHash` e `VerificarPassword`), com a referência de ligação `dac_DAC2627ServicoHash`. A chave do serviço está na ligação, nunca no fluxo nem na solução.

## DAC2627_Utilizador_Entrar

- Entradas: `Email` e `Password`.
- Procura o utilizador pelo email. Se não existir, estiver inativo ou não tiver password, responde «Email ou password incorretos.»: a mesma mensagem da password errada, para não revelar que emails existem.
- Se `Bloqueado até` ainda não passou, responde que a conta está bloqueada.
- `Verificar` chama `VerificarPassword` com a password, o salt, o hash e as iterações. Certa: zera as tentativas, grava o último acesso, gera o testemunho (`replace(concat(guid(),guid()),'-','')`, 64 carateres) com validade de 8 horas e devolve-o com o nome, o perfil, o identificador do utilizador e o do cliente. Errada: soma uma tentativa, e à quinta bloqueia 15 minutos.
- O testemunho é gerado na própria atualização (protegida) e lido da resposta dela, porque uma ação Compose não aceita a proteção dos dados.

## DAC2627_Utilizador_DefinirPassword

- Entradas: `Token`, `UtilizadorId` (vazio = o próprio), `NovaPassword` e `PasswordAtual`.
- Lê a sessão pelo testemunho (válido, não expirado, utilizador ativo). O próprio tem de enviar a password atual, que é verificada no serviço. Para outro utilizador, só um Admin.
- `GerarHash` devolve o hash e um salt novo, gravados com as iterações e o algoritmo. As tentativas falhadas e o bloqueio são repostos. Quando é um Admin a definir a password de outro, as sessões abertas desse utilizador deixam de valer.

## DAC2627_Pedido_Decidir

- Entradas: `Token`, `PedidoId`, `Acao` (`propor_aprovar`, `propor_rejeitar`, `aprovar`, `rejeitar`) e `Comentario`.
- `Validar` (Switch) recusa, por esta ordem: o perfil Cliente, um pedido que não está em Revisão, um pedido com decisão final, uma ação desconhecida, uma proposta feita por quem não é Gestor, uma decisão final tomada por quem não é Admin e uma rejeição sem justificação.
- Proposta: grava a Decisão «Proposta: …», Proposta por, Comentário da proposta e Data da proposta. Decisão final: grava Aprovado ou Rejeitado, Decidido por, ComentarioDecisao (com o nome do Admin) e DataDecisao.
- O perfil vem da sessão no Dataverse. A app só mostra os botões certos a cada perfil, mas não é ela que decide quem pode, porque o que vem da app pode ser forjado.
- Desde 3/12/2026 a proposta limpa também `dac_propostaporcontacto` e a decisão limpa `dac_decididoporcontacto` (`@null`), para não ficar o autor antigo que veio do site.

## Testes de 20/11/2026

| Pedido | Valor | Resultado |
|---|---|---|
| PED-1179 | 100 | Automático, «o valor 100 não é superior ao limite de 500» |
| PED-1180 | 500 | Automático (fronteira: a condição é estritamente superior) |
| PED-1181 | 750 | Revisão, Decisao = Aguarda decisão, email de decisão enviado |
| PED-1182 | sem valor (Web API) | Erro, «Dados inválidos: o pedido não tem valor» |
| PED-1179 | 100 outra vez (PATCH) | execução de 0,5 s que termina em `Terminar_nada_a_fazer`, sem mexer no pedido |
| PED-1183 | 900, registado em nome do Cliente Demo (Web API) | Revisão, Aguarda decisão. O Notificar caiu no ramo Aguarda e enviou o aviso ao Gestor Demo |

# Fluxos do site Power Pages (3/12/2026)

Criados a 3/12/2026 por `dataverse/pp_fluxos.js` (Web API, com o separador aberto na organização), na solução DAC2627, com a referência de ligação `dac_dac2627dataverse`. Juntados ao site DAC2627 PP em **Configurar › Fluxos de cloud**, cada um com uma só função web. O endereço que o site chama é `/_api/cloudflow/v1.0/trigger/<id do fluxo>`.

O gatilho é «When Power Pages calls a flow» (`kind: PowerPages`). A plataforma recusa com HTTP 403 quem não tem a função do fluxo, antes de o fluxo correr, e acrescenta ao corpo o `userId`, que é o id do contacto e não pode ser trocado pelo browser (teste de 3/12/2026, `claude/Power_Pages_teste_gatilho.md` no projeto). As entradas chegam com o nome interno (`text`, `text_1`, `text_2`): o browser envia `PedidoId`, `Acao` e `Comentario`. A resposta («Return value(s) to Power Pages», `kind: PowerPages`) leva só `resultado` ("ok" ou "erro") e `mensagem`.

## PP_Pedido_Propor (função web Gestor)

- Entradas: `PedidoId`, `Acao` (`aprovar` ou `rejeitar`) e `Comentario`.
- Lê o contacto pelo `userId` e recusa um `PedidoId` que não tenha forma de GUID antes de ler o pedido.
- `Validar` (Switch) recusa, por esta ordem: um pedido que não está em Revisão, um pedido com decisão final, uma ação desconhecida e uma proposta de rejeição sem comentário.
- Grava a Decisão «Proposta: …», `dac_PropostaPorContacto` (o contacto), Comentário da proposta e Data da proposta, e limpa `dac_PropostaPor`. Uma proposta nova substitui a anterior (decisão do utilizador, 3/12/2026).

## PP_Pedido_Decidir (função web Admin)

- As mesmas entradas e a mesma validação. Rejeitar exige justificação.
- Grava Aprovado ou Rejeitado, `dac_DecididoPorContacto`, ComentarioDecisao com «(nome, Admin, pelo site)» e DataDecisao, e limpa `dac_DecididoPor`.
- O fluxo não lê funções web: quem chega ao fluxo já passou a verificação da plataforma. Por isso não precisa de ler `mspp_webrole`, que no modelo de dados melhorado é uma tabela virtual.

O `DAC2627_Pedido_Notificar` trata a mudança de Decisão como na app, venha ela do site ou da app.

## Testes de 3/12/2026 (site, contacto com as funções Cliente, Gestor e Admin)

| Pedido | Passo | Resultado |
|---|---|---|
| PED-1188 | Novo pedido no site, 650 € | Gravado pela Web API do site. Classificar: Revisão, Aguarda decisão |
| PED-1188 | Propor rejeitar com comentário vazio (chamada direta) | «Para propor a rejeição é preciso escrever o comentário.» |
| — | Propor com `PedidoId` = `lixo` | «Pedido inválido.» |
| PED-1188 | Propor aprovar, com comentário | Proposta: aprovar, Proposta por (site) = o contacto |
| PED-1188 | Aprovar, com justificação | Aprovado, Decidido por (site) = o contacto |
| PED-1188 | Rejeitar depois de aprovado (chamada direta) | «Este pedido já tem decisão final.» |
| PED-1189 | Novo pedido no site, 800 €, propor rejeitar e rejeitar | Rejeitado. A limpeza com `@null` das colunas da app não deu erro. O botão Rejeitar sem justificação foi travado no browser e o foco foi para a caixa |

