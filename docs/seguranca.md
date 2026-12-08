# Segurança da Ficha 04 · Revisão

Estado a 8/12/2026, a partir do repositório (`dataverse/schema.md`, `dataverse/fluxos.md`, `dataverse/pp_fluxos.js`, `src/screens/scrL4Pedidos.pa.yaml`). As funções de segurança do Dataverse e a configuração do site Power Pages não estão no repositório; o que delas depende está marcado **a confirmar no ambiente**.

**Em resumo:** a autorização está bem feita nos fluxos, mas as colunas que os fluxos protegem continuam abertas a escrita direta. Quem tem escrita na tabela Pedido pode pôr `Aprovado` sem passar por eles.

## O que está bem

| Peça | Porque está bem |
|---|---|
| Passwords | Nunca guardadas: só hash PBKDF2-SHA256 (600 000 iterações) e salt, calculados no `azure/servico-hash`. Comparação em tempo constante e chave do serviço fora do repositório |
| Hash, salt e testemunho | Segurança de coluna em `dac_passwordhash`, `dac_passwordsalt` e `dac_sessaotoken`: só o administrador e os fluxos os leem |
| Entrada | Mesma mensagem para email inexistente e password errada, bloqueio de 15 minutos à quinta tentativa, sessão de 8 horas |
| Decisão na app | `DAC2627_Pedido_Decidir` lê o perfil da sessão no Dataverse, não da app, e valida as regras (o Gestor propõe, o Admin decide, rejeição com justificação) |
| Decisão no site | `PP_Pedido_Propor` e `PP_Pedido_Decidir` só aceitam as funções web Gestor e Admin, e o contacto vem no `userId` acrescentado pela plataforma, que o browser não substitui (testes T2 e T3, 3/12/2026) |
| Dados sensíveis nos fluxos | Entradas e saídas protegidas nas ações que tocam em passwords e testemunhos |

## Lacunas

### 1. As colunas da decisão aceitam escrita direta

`dac_decisao`, `dac_propostapor`, `dac_decididopor`, `dac_propostaporcontacto`, `dac_decididoporcontacto`, `dac_comentarioproposta`, `dac_dataproposta`, `dac_comentariodecisao` e `dac_datadecisao` não têm segurança de coluna.

O `schema.md` diz que «são escritas só pelo fluxo», mas isso é o que a app faz, não o que o Dataverse impõe. Os utilizadores da app precisam de escrita na tabela Pedido para o CRUD da Ficha 04. Com essa escrita, qualquer um deles pode mudar a decisão:
- noutra app ou no Excel ligado ao Dataverse;
- na Web API;
- numa fórmula `Patch(Pedidos, …, {Decisao: 'Decisao (Pedidos)'.Aprovado})` escrita no Studio.

Os fluxos validam bem quem pode decidir, mas só se forem o único caminho.

**O mesmo vale para as colunas de processamento** (`dac_tratamento`, `dac_processado`, `dac_valorprocessado`, …): o `CLAUDE.md` diz que são escritas só pelos fluxos, mas também não têm segurança de coluna.

### 2. «Registado por» é escrito pela app

`dac_registadopor` é preenchido pela app com um `Patch` depois do `SubmitForm`, a partir de `gblL4dSessao.utilizadorid` (`scrL4Pedidos`, `frmL4Pedido.OnSuccess`). O próprio projeto já reconhece que o que vem da app pode ser forjado: alguém pode registar um pedido em nome de outro utilizador.

### 3. O perfil Cliente só é filtrado na app

Na app, o Cliente vê só os pedidos do seu cliente porque a galeria filtra por `locL4Cliente`. No Dataverse, a leitura de Pedido é a da função de segurança de quem corre a app. Se for de âmbito organização, a Web API mostra os pedidos de todos os clientes.

No site isto está resolvido: a permissão de tabela de âmbito Contacto, pela coluna `dac_contacto` do Cliente, mostra a cada cliente só os seus dados.

### 4. Site: permissões de tabela e Web API (a confirmar no ambiente)

As permissões de tabela e as definições da Web API do site estão no Power Pages, não no repositório. Se as funções web Gestor ou Admin tiverem **Escrever** em Pedido, ou se a Web API do site tiver as colunas da decisão em `Webapi/dac_pedido/fields`, a lacuna 1 repete-se no site. Os fluxos `PP_` deixam de ser o único caminho.

## Proposta

Por ordem. Os passos 1 e 2 fecham as lacunas 1 e 4; o 3 fecha a lacuna 2; o 4, a lacuna 3.

1. **Segurança de coluna nas colunas da decisão e do processamento.**
   1. Em **Tabelas › Pedido › Colunas**, ativar **Segurança de coluna** nas colunas da lacuna 1.
   2. Em **Definições › Utilizadores e permissões › Perfis de segurança de coluna**, criar o perfil **DAC2627 Leitura da decisão**, com Ler = Permitido, Atualizar = Não permitido e Criar = Não permitido nessas colunas. Atribuí-lo à equipa ou aos utilizadores da app.
   3. Os fluxos correm com a ligação do dono da solução e continuam a escrever.
   - **Sem o perfil, os utilizadores deixam de ler a decisão:** a app passa a mostrar estas colunas vazias. O perfil de leitura é obrigatório.
   - **Limite:** a segurança de coluna não se aplica a quem tem a função Administrador de Sistema. Num ambiente de programador pessoal, onde o aluno é administrador, não muda nada. Só protege num ambiente partilhado, com utilizadores em funções básicas. Isto deve ficar dito no manual.
2. **Site: só leitura em Pedido para as funções web Gestor e Admin.** A escrita da decisão faz-se só pelos fluxos `PP_`. **A confirmar** em Power Pages › Segurança › Permissões de tabela e nas definições do site:
   - As permissões de tabela de Pedido dão **Ler** às funções web Gestor e Admin, e não **Escrever**.
   - Se a Web API do site estiver ativa para a tabela (`Webapi/dac_pedido/enabled = true`), a lista `Webapi/dac_pedido/fields` tem só as colunas que o site lê e nenhuma das colunas da decisão. O valor `*` deixou de ser aceite a 14/09/2026: um site que ainda o tenha deixou de ter a Web API a funcionar nesta tabela.
   - Os perfis de segurança de coluna do passo 1 só se aplicam ao site com o **modelo de autorização avançada** do Power Pages, ainda em pré-visualização. Sem ele, as permissões de tabela e a lista de colunas da Web API são a proteção do lado do site.
3. **«Registado por» pelo servidor.** Duas formas:
   - um fluxo `DAC2627_Pedido_Registar(Token, PedidoId)` que lê o utilizador da sessão, como o `Decidir`, e o grava;
   - ou o `DAC2627_Pedido_Classificar`, que já corre ao criar o pedido, a gravá-lo a partir do testemunho.
   Em qualquer dos casos, a app deixa de fazer o `Patch` e a coluna entra no passo 1.
4. **Cliente: visibilidade pelas linhas, não pela galeria.** Num ambiente partilhado, a função de segurança dos utilizadores da app passa a ter leitura de Pedido de âmbito Utilizador ou Unidade de negócio, com os pedidos atribuídos à equipa do cliente. Como exercício de aula, chega dizer no manual que o filtro da galeria é organização do ecrã e não segurança, como o `CLAUDE.md` já diz do login.

## Como testar depois

| Teste | Esperado |
|---|---|
| Com um utilizador em função básica (não administrador), noutra app ou na Web API, `PATCH dac_pedidos(<id>)` com `{"dac_decisao": 774300001}` | Recusado: sem permissão de atualização na coluna |
| O mesmo utilizador abre a Ficha 04 · Revisão | Vê a decisão (o perfil de leitura funciona) |
| O Admin decide pela app | `DAC2627_Pedido_Decidir` grava a decisão (o fluxo continua a escrever) |
| No site, um contacto Gestor chama a Web API do site para mudar `dac_decisao` | Recusado |
| No site, o mesmo Gestor propõe pelo botão | `PP_Pedido_Propor` grava a proposta |

## Nota para o manual

O login próprio da Revisão é bom material de aula sobre hashing, sessões e autorização no servidor. Numa app real da Power Platform, a identidade vem do Microsoft Entra ID (`User()`), e o que cada pessoa vê e escreve vem das funções de segurança e dos perfis de segurança de coluna do Dataverse. Convém que o manual o diga explicitamente, para os alunos não levarem o padrão do login próprio para fora da aula.

## Fontes

- [Column-level security to control access](https://learn.microsoft.com/power-platform/admin/field-level-security), Microsoft Learn: perfis de segurança de coluna, e «column-level security doesn't apply for users who have the system administrator role».
- [Column-level security by using code](https://learn.microsoft.com/power-apps/developer/data-platform/column-level-security), Microsoft Learn: `FieldSecurityProfile` e `FieldPermission` (`CanRead`, `CanUpdate`, `CanCreate`: 0 não permitido, 4 permitido), para automatizar o passo 1 por script, como os outros `dataverse/*.js`.
- [Security roles and privileges](https://learn.microsoft.com/power-platform/admin/security-roles-privileges), Microsoft Learn: âmbitos Utilizador, Unidade de negócio e Organização.
- [Table permissions](https://learn.microsoft.com/power-pages/security/table-permissions), Microsoft Learn: permissões de tabela do Power Pages e âmbito Contacto.
- [Column security profile (preview)](https://learn.microsoft.com/power-pages/security/column-security-profile), Microsoft Learn: perfis de coluna no site, só com o modelo de autorização avançada.
- [Portals Web API overview](https://learn.microsoft.com/power-pages/configure/web-api-overview), Microsoft Learn: `Webapi/<tabela>/enabled` e `Webapi/<tabela>/fields`, e o fim do `*`.
