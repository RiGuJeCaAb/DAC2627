'use strict';
// APP DAC2627 · serviço de hash PBKDF2 para a revisão de pedidos (Azure App Service, Node.js, sem dependências).
//   POST /api/hash       {"password"}                              → {"algoritmo","iteracoes","salt","hash"}
//   POST /api/verificar  {"password","salt","hash","iteracoes"}    → {"valido": true|false}
//   POST /api/ler-ficha  {"nome","conteudo" (base64)}               → {"lido","formato","sha256","tamanho","campos","em_falta","avisos"}
//                        ou os bytes do ficheiro (application/octet-stream) com o nome em x-nome-ficheiro ou ?nome=
//   GET  /api/estado                                                → {"estado":"ok"}  (sem chave, para a verificação de saúde)
// Autenticação: cabeçalho x-api-key igual à definição DAC_CHAVE_API da aplicação web (nunca no código nem no git).
// As respostas e os registos nunca contêm a password.
const http = require('node:http');
const crypto = require('node:crypto');
const pbkdf2 = require('./pbkdf2');
const ficha = require('./ficha');
const { lerFichaNoFio } = require('./ficha_fio');

const CHAVE = process.env.DAC_CHAVE_API || '';
const PORTA = process.env.PORT || 8080;
const MAX_CORPO = 4096;
// 20 MB em base64 ocupam cerca de 26,7 MB, mais o nome e as aspas do JSON.
const MAX_CORPO_FICHA = 28 * 1000 * 1000;

function responder(res, status, corpo) {
  const json = JSON.stringify(corpo);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(json);
}

function chaveValida(req) {
  const recebida = Buffer.from(String(req.headers['x-api-key'] || ''));
  const esperada = Buffer.from(CHAVE);
  if (!CHAVE || recebida.length !== esperada.length) return false;
  return crypto.timingSafeEqual(recebida, esperada);
}

// Resolve com o objeto JSON, com null se não for JSON válido, ou com { demasiadoGrande: true }.
function lerJson(req, max = MAX_CORPO) {
  return new Promise((resolve) => {
    const partes = [];
    let tamanho = 0;
    let terminado = false;
    req.on('data', (parte) => {
      if (terminado) return;
      tamanho += parte.length;
      if (tamanho > max) { terminado = true; partes.length = 0; resolve({ demasiadoGrande: true }); req.resume(); return; }
      partes.push(parte);
    });
    req.on('end', () => { if (terminado) return; try { resolve(JSON.parse(Buffer.concat(partes).toString('utf8'))); } catch { resolve(null); } });
    req.on('error', () => { if (!terminado) resolve(null); });
  });
}

// Corpo binário até `max` bytes. Resolve com o Buffer, ou com null se passar o limite.
function lerBinario(req, max) {
  return new Promise((resolve) => {
    const declarado = Number(req.headers['content-length']);
    if (Number.isFinite(declarado) && declarado > max) { req.resume(); return resolve(null); }
    const partes = [];
    let tamanho = 0;
    let excedeu = false;
    req.on('data', (parte) => {
      if (excedeu) return;
      tamanho += parte.length;
      if (tamanho > max) { excedeu = true; partes.length = 0; return; }
      partes.push(parte);
    });
    req.on('end', () => resolve(excedeu ? null : Buffer.concat(partes, tamanho)));
    req.on('error', () => resolve(null));
  });
}

function nomeDoPedido(req) {
  const cabecalho = req.headers['x-nome-ficheiro'];
  let nome = '';
  try { nome = cabecalho ? decodeURIComponent(String(cabecalho)) : (new URL(req.url, 'http://local').searchParams.get('nome') || ''); } catch { nome = String(cabecalho || ''); }
  return nome.replace(/[\\/\0\r\n]/g, '_').slice(0, 255);
}

// As leituras fazem-se uma de cada vez: dois fios ao mesmo tempo podiam passar o 1 GB do F1.
let vez = Promise.resolve();
const naVez = (f) => { const p = vez.then(f); vez = p.catch(() => {}); return p; };

async function responderFicha(res, nome, buf) {
  try {
    const r = await naVez(() => lerFichaNoFio(nome, buf));
    console.log(`ficha lida (${r.formato}, ${r.tamanho} bytes, ${r.lido ? 'completa' : `faltam ${r.em_falta.length}, avisos ${r.avisos.length}`})`);
    return responder(res, 200, r);
  } catch (e) {
    if (e instanceof ficha.ErroFicha) return responder(res, e.status, { erro: e.message });
    throw e;
  }
}

// Duas formas de envio. Binária (recomendada para a ação HTTP do Power Automate: sem os 33 % do base64)
// ou JSON com o conteúdo em base64 (cómoda para testes e para o conector personalizado, até ~3 MB).
// No F1 (1 GB, um núcleo partilhado) só se aceitam duas fichas ao mesmo tempo, uma a ler e outra à espera: a terceira
// recebe 503 e o fluxo volta a tentar (política de repetição da ação HTTP). Assim um pico de envios não esgota a memória.
const MAX_FICHAS_EM_CURSO = 2;
let fichasEmCurso = 0;

async function lerFicha(req, res) {
  if (fichasEmCurso >= MAX_FICHAS_EM_CURSO) {
    req.resume();
    res.setHeader('Retry-After', '5');
    return responder(res, 503, { erro: 'O serviço está a ler outras fichas. Tenta de novo dentro de segundos.' });
  }
  fichasEmCurso++;
  try { return await lerFichaAgora(req, res); } finally { fichasEmCurso--; }
}

async function lerFichaAgora(req, res) {
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
    const nome = nomeDoPedido(req);
    if (!nome) { req.resume(); return responder(res, 400, { erro: 'Falta o nome do ficheiro (cabeçalho x-nome-ficheiro ou ?nome=).' }); }
    const buf = await lerBinario(req, ficha.MAX_BYTES);
    if (!buf) return responder(res, 413, { erro: 'O ficheiro passa os 20 MB.' });
    return responderFicha(res, nome, buf);
  }
  const corpo = await lerJson(req, MAX_CORPO_FICHA);
  if (corpo && corpo.demasiadoGrande) return responder(res, 413, { erro: 'O ficheiro passa os 20 MB.' });
  if (!corpo || typeof corpo.nome !== 'string' || typeof corpo.conteudo !== 'string') {
    return responder(res, 400, { erro: 'O corpo tem de ser JSON com "nome" e "conteudo" (base64).' });
  }
  const b64 = corpo.conteudo.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return responder(res, 400, { erro: 'O conteúdo não está em base64.' });
  return responderFicha(res, corpo.nome, Buffer.from(b64, 'base64'));
}

async function tratar(req, res) {
  const rota = (req.url || '').split('?')[0];
  if (req.method === 'GET' && rota === '/api/estado') return responder(res, 200, { estado: 'ok' });
  if (req.method !== 'POST' || !['/api/hash', '/api/verificar', '/api/ler-ficha'].includes(rota)) return responder(res, 404, { erro: 'Rota inexistente.' });
  if (!chaveValida(req)) { req.resume(); return responder(res, 401, { erro: 'Chave em falta ou inválida.' }); }
  if (rota === '/api/ler-ficha') return lerFicha(req, res);
  const corpo = await lerJson(req);
  if (!corpo || corpo.demasiadoGrande) return responder(res, 400, { erro: 'O corpo tem de ser JSON (até 4 KB).' });

  if (rota === '/api/hash') {
    const problema = pbkdf2.validarPassword(corpo.password);
    if (problema) return responder(res, 400, { erro: problema });
    const r = pbkdf2.gerar(corpo.password);
    console.log(`hash gerado (${r.algoritmo}, ${r.iteracoes} iterações)`);
    return responder(res, 200, r);
  }
  if (typeof corpo.password !== 'string') return responder(res, 400, { erro: 'Faltam a password, o salt, o hash ou as iterações.' });
  try {
    const valido = pbkdf2.verificar(corpo.password, corpo.salt, corpo.hash, corpo.iteracoes);
    console.log(`verificação: ${valido ? 'válida' : 'inválida'}`);
    return responder(res, 200, { valido });
  } catch (e) {
    return responder(res, 400, { erro: e.message });
  }
}

const servidor = http.createServer((req, res) => {
  tratar(req, res).catch(() => responder(res, 500, { erro: 'Erro interno.' }));
});
if (require.main === module) {
  if (!CHAVE) console.warn('Aviso: DAC_CHAVE_API não está definida, todas as chamadas a /api/hash, /api/verificar e /api/ler-ficha devolvem 401.');
  servidor.listen(PORTA, () => console.log(`servico-hash à escuta na porta ${PORTA}`));
}
module.exports = servidor;
