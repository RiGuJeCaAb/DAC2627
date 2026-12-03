// Power Pages (opção B) — cria na solução DAC2627 os fluxos chamados pelo site:
//   PP_Pedido_Propor  (função web Gestor): propor aprovar ou rejeitar um pedido em Revisão;
//   PP_Pedido_Decidir (função web Admin):  decisão final, aprovar ou rejeitar.
// Gatilho «When Power Pages calls a flow». A plataforma recusa quem não tem a função do fluxo (teste T2, 3/12/2026)
// e acrescenta ao corpo o userId (o id do contacto), que o browser não consegue substituir (T3). O fluxo grava esse
// contacto em «Proposta por (contacto)» ou «Decidido por (contacto)» e valida as regras de negócio do
// DAC2627_Pedido_Decidir da app. Responde só com resultado e mensagem: nunca o corpo nem os cabeçalhos do gatilho.
// Correr num separador aberto em https://org0f43a370.crm4.dynamics.com. Idempotente: atualiza o que já existe.
// Depois: juntar os dois fluxos ao site (Power Pages › Configurar › Fluxos de cloud), cada um só com a sua função web.
const API = '/api/data/v9.2/';
const H = { 'Content-Type': 'application/json; charset=utf-8', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0', Accept: 'application/json', 'MSCRM.SolutionUniqueName': 'DAC2627', Prefer: 'return=representation' };
const log = [];
const get = (u) => fetch(API + u, { headers: { Accept: 'application/json' } }).then((r) => r.json());

const DV = { nome: 'dac_dac2627dataverse', api: 'shared_commondataserviceforapps' };
const refs = { [DV.api]: { runtimeSource: 'embedded', connection: { connectionReferenceLogicalName: DV.nome }, api: { name: DV.api } } };
const AUTH = "@parameters('$authentication')";
const host = (op) => ({ connectionName: DV.api, operationId: op, apiId: '/providers/Microsoft.PowerApps/apis/' + DV.api });
const dv = (op, parameters, runAfter = {}) => ({ runAfter, type: 'OpenApiConnection', inputs: { host: host(op), parameters, authentication: AUTH } });
const def = (triggers, actions) => ({
  $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#', contentVersion: '1.0.0.0',
  parameters: { $connections: { defaultValue: {}, type: 'Object' }, $authentication: { defaultValue: {}, type: 'SecureObject' } }, triggers, actions,
});
const T = 774300000;
const TR_REVISAO = T + 2;
const DEC = { aprovado: T + 1, rejeitado: T + 2, proporAprovar: T + 3, proporRejeitar: T + 4 };

// Gatilho do Power Pages. As entradas chegam com o nome interno (text, text_1, …); o browser envia-as pelo nome visível.
// Sem entradas protegidas: o Power Pages não aceita passar parâmetros a um fluxo com secure inputs.
const texto = (titulo, desc) => ({ title: titulo, type: 'string', description: desc, 'x-ms-content-hint': 'TEXT', 'x-ms-dynamically-added': true });
const gatilhoSite = (campos) => ({
  manual: {
    type: 'Request', kind: 'PowerPages',
    inputs: { schema: { type: 'object', properties: Object.fromEntries(campos.map(([t, d], i) => [i ? 'text_' + i : 'text', texto(t, d)])), required: campos.map((_, i) => (i ? 'text_' + i : 'text')) } },
  },
});
const ENTRADA = (i) => `triggerBody()?['${i ? 'text_' + i : 'text'}']`;
const CONTACTO = "triggerBody()?['userId']"; // acrescentado pela plataforma: o contacto de quem está no site

// Resposta ao site: só resultado e mensagem
const responder = (resultado, mensagem, runAfter) => ({
  runAfter, type: 'Response', kind: 'PowerPages',
  inputs: {
    statusCode: 200, body: { resultado, mensagem },
    schema: { type: 'object', properties: { resultado: { title: 'resultado', type: 'string', 'x-ms-dynamically-added': true }, mensagem: { title: 'mensagem', type: 'string', 'x-ms-dynamically-added': true } } },
  },
});
const terminar = (runAfter) => ({ runAfter, type: 'Terminate', inputs: { runStatus: 'Succeeded' } });
const recusar = (msg, ramo) => ({ actions: { [`Responder_${ramo}`]: responder('erro', msg, {}), [`Terminar_${ramo}`]: terminar({ [`Responder_${ramo}`]: ['Succeeded'] }) } });

const P = "outputs('Ler_pedido')?['body']";
const C = "outputs('Ler_contacto')?['body']";
const ACAO = `toLower(trim(coalesce(${ENTRADA(1)},'')))`;
const COMENT = `trim(coalesce(${ENTRADA(2)},''))`;

// Leitura comum: o contacto (tem de existir) e o pedido
const ler = () => ({
  Ler_contacto: dv('GetItem', { entityName: 'contacts', recordId: `@${CONTACTO}`, $select: 'contactid,fullname' }),
  Ler_pedido: dv('GetItem', { entityName: 'dac_pedidos', recordId: `@${ENTRADA(0)}`, $select: 'dac_pedidoid,dac_numeropedido,dac_tratamento,dac_decisao' }, { Ler_contacto: ['Succeeded'] }),
});
const validar = (extra) => ({
  runAfter: { Ler_pedido: ['Succeeded'] }, type: 'Switch',
  expression: `@if(not(equals(${P}?['dac_tratamento'],${TR_REVISAO})),'nao_revisao',if(or(equals(${P}?['dac_decisao'],${DEC.aprovado}),equals(${P}?['dac_decisao'],${DEC.rejeitado})),'ja_decidido',if(not(contains(createArray('aprovar','rejeitar'),${ACAO})),'acao',if(and(equals(${ACAO},'rejeitar'),empty(${COMENT})),'comentario','ok'))))`,
  cases: {
    nao_revisao: { case: 'nao_revisao', ...recusar('Só os pedidos em Revisão são decididos.', 'nao_revisao') },
    ja_decidido: { case: 'ja_decidido', ...recusar('Este pedido já tem decisão final.', 'ja_decidido') },
    acao: { case: 'acao', ...recusar('Ação desconhecida.', 'acao') },
    comentario: { case: 'comentario', ...recusar(extra.semComentario, 'comentario') },
  },
  default: { actions: {} },
});
const erroTecnico = (msg) => ({ Tratar_erro: { runAfter: { Tentar: ['Failed', 'TimedOut'] }, type: 'Scope', actions: { Responder_erro: responder('erro', msg, {}) } } });
const atualizarPedido = (campos, runAfter) => dv('UpdateOnlyRecord', { entityName: 'dac_pedidos', recordId: `@${P}?['dac_pedidoid']`, ...Object.fromEntries(Object.entries(campos).map(([k, v]) => ['item/' + k, v])) }, runAfter);

// PP_Pedido_Propor: uma nova proposta substitui a anterior (decisão do utilizador, 3/12/2026)
const propor = def(gatilhoSite([
  ['PedidoId', 'GUID do pedido'],
  ['Acao', 'aprovar ou rejeitar'],
  ['Comentario', 'Comentário da proposta (obrigatório para propor rejeitar)'],
]), {
  Tentar: {
    runAfter: {}, type: 'Scope',
    actions: {
      ...ler(),
      Validar: validar({ semComentario: 'Para propor a rejeição é preciso escrever o comentário.' }),
      Gravar_proposta: atualizarPedido({
        dac_decisao: `@if(equals(${ACAO},'aprovar'),${DEC.proporAprovar},${DEC.proporRejeitar})`,
        'dac_PropostaPorContacto@odata.bind': `/contacts(@{${CONTACTO}})`,
        'dac_PropostaPor@odata.bind': '@null', // a proposta nova substitui a anterior, mesmo que tenha vindo da app
        dac_comentarioproposta: `@{${COMENT}}`, dac_dataproposta: '@utcNow()',
      }, { Validar: ['Succeeded'] }),
      Responder_ok: responder('ok', `Pedido @{${P}?['dac_numeropedido']}: proposta de @{if(equals(${ACAO},'aprovar'),'aprovação','rejeição')} registada por @{${C}?['fullname']}.`, { Gravar_proposta: ['Succeeded'] }),
    },
  },
  ...erroTecnico('Não foi possível gravar a proposta. O pedido existe e ainda está em Revisão?'),
});

// PP_Pedido_Decidir: decisão final do Admin
const decidir = def(gatilhoSite([
  ['PedidoId', 'GUID do pedido'],
  ['Acao', 'aprovar ou rejeitar'],
  ['Comentario', 'Justificação (obrigatória para rejeitar)'],
]), {
  Tentar: {
    runAfter: {}, type: 'Scope',
    actions: {
      ...ler(),
      Validar: validar({ semComentario: 'Para rejeitar é preciso escrever a justificação.' }),
      Gravar_decisao: atualizarPedido({
        dac_decisao: `@if(equals(${ACAO},'aprovar'),${DEC.aprovado},${DEC.rejeitado})`,
        'dac_DecididoPorContacto@odata.bind': `/contacts(@{${CONTACTO}})`,
        'dac_DecididoPor@odata.bind': '@null',
        dac_comentariodecisao: `@{if(empty(${COMENT}),'Sem comentário.',${COMENT})} (@{${C}?['fullname']}, Admin, pelo site)`, dac_datadecisao: '@utcNow()',
      }, { Validar: ['Succeeded'] }),
      Responder_ok: responder('ok', `Pedido @{${P}?['dac_numeropedido']}: @{if(equals(${ACAO},'aprovar'),'aprovado','rejeitado')} por @{${C}?['fullname']}.`, { Gravar_decisao: ['Succeeded'] }),
    },
  },
  ...erroTecnico('Não foi possível gravar a decisão. O pedido existe e ainda está em Revisão?'),
});

// Antes de ler o pedido, recusar um PedidoId que não é um GUID (o GetItem com lixo dava erro técnico)
for (const d of [propor, decidir]) {
  d.actions.Tentar.actions.Ler_pedido.runAfter = { Id_valido: ['Succeeded'] };
  d.actions.Tentar.actions.Id_valido = {
    runAfter: { Ler_contacto: ['Succeeded'] }, type: 'If',
    expression: { equals: [`@and(equals(length(coalesce(${ENTRADA(0)},'')),36),equals(length(split(coalesce(${ENTRADA(0)},''),'-')),5))`, false] },
    ...recusar('Pedido inválido.', 'id'), else: { actions: {} },
  };
}

const FLUXOS = [
  { nome: 'PP_Pedido_Propor', desc: 'Power Pages · chamado pelo site (função web Gestor): propor aprovar ou rejeitar um pedido em Revisão. Grava o contacto em Proposta por (contacto). Uma nova proposta substitui a anterior.', def: propor },
  { nome: 'PP_Pedido_Decidir', desc: 'Power Pages · chamado pelo site (função web Admin): decisão final, aprovar ou rejeitar. Grava o contacto em Decidido por (contacto). Rejeitar exige justificação.', def: decidir },
];
const ids = {};
for (const f of FLUXOS) {
  const clientdata = JSON.stringify({ properties: { connectionReferences: refs, definition: f.def, templateName: null }, schemaVersion: '1.0.0.0' });
  const ex = await get('workflows?$select=workflowid,statecode&$filter=' + encodeURIComponent(`category eq 5 and name eq '${f.nome}'`));
  if (ex.value.length) {
    const id = ex.value[0].workflowid;
    if (ex.value[0].statecode === 1) await fetch(API + `workflows(${id})`, { method: 'PATCH', headers: H, body: JSON.stringify({ statecode: 0, statuscode: 1 }) });
    const r = await fetch(API + `workflows(${id})`, { method: 'PATCH', headers: H, body: JSON.stringify({ clientdata, description: f.desc }) });
    log.push('fluxo atualizado ' + f.nome + ' ' + r.status + (r.ok ? '' : ' ' + (await r.text()).slice(0, 300))); ids[f.nome] = id;
  } else {
    const r = await fetch(API + 'workflows', { method: 'POST', headers: H, body: JSON.stringify({ name: f.nome, description: f.desc, category: 5, type: 1, primaryentity: 'none', clientdata }) });
    const t = await r.text();
    if (!r.ok) { log.push('falhou criar ' + f.nome + ' ' + r.status + ' ' + t.slice(0, 400)); continue; }
    const w = JSON.parse(t); log.push('fluxo criado ' + f.nome); ids[f.nome] = w.workflowid;
  }
}
for (const [nome, id] of Object.entries(ids)) {
  const r = await fetch(API + `workflows(${id})`, { method: 'PATCH', headers: H, body: JSON.stringify({ statecode: 1, statuscode: 2 }) });
  log.push('ativar ' + nome + ' ' + r.status + (r.ok ? '' : ' ' + (await r.text()).slice(0, 400)));
}
({ log, ids });
