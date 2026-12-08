'use strict';
const test = require('node:test');
const assert = require('node:assert');
process.env.DAC_CHAVE_API = 'chave-de-teste-local';
const servidor = require('../server');

let base;
test.before(() => new Promise((r) => servidor.listen(0, () => { base = `http://127.0.0.1:${servidor.address().port}`; r(); })));
test.after(() => servidor.close());

const post = (rota, corpo, chave = 'chave-de-teste-local') =>
  fetch(base + rota, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': chave }, body: JSON.stringify(corpo) });

test('estado responde sem chave', async () => {
  const r = await fetch(base + '/api/estado');
  assert.strictEqual(r.status, 200);
});

test('sem chave ou com chave errada devolve 401', async () => {
  assert.strictEqual((await post('/api/hash', { password: 'abcdefgh1' }, '')).status, 401);
  assert.strictEqual((await post('/api/hash', { password: 'abcdefgh1' }, 'errada')).status, 401);
});

test('hash e verificação de ponta a ponta', async () => {
  const h = await (await post('/api/hash', { password: 'Revisao-2026' })).json();
  assert.strictEqual(h.iteracoes, 600000);
  assert.ok(!JSON.stringify(h).includes('Revisao-2026'));
  const ok = await (await post('/api/verificar', { password: 'Revisao-2026', salt: h.salt, hash: h.hash, iteracoes: h.iteracoes })).json();
  const ko = await (await post('/api/verificar', { password: 'revisao-2026', salt: h.salt, hash: h.hash, iteracoes: h.iteracoes })).json();
  assert.deepStrictEqual([ok.valido, ko.valido], [true, false]);
});

test('password curta e corpo inválido devolvem 400', async () => {
  assert.strictEqual((await post('/api/hash', { password: 'curta' })).status, 400);
  const r = await fetch(base + '/api/hash', { method: 'POST', headers: { 'x-api-key': 'chave-de-teste-local' }, body: 'não é json' });
  assert.strictEqual(r.status, 400);
});

// ---------- /api/ler-ficha (APP DACEventReq) ----------
const enviarFicha = (corpo, nome, chave = 'chave-de-teste-local') =>
  fetch(base + '/api/ler-ficha', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-api-key': chave, ...(nome ? { 'x-nome-ficheiro': encodeURIComponent(nome) } : {}) }, body: corpo });

test('ler-ficha: lê um TXT de ponta a ponta, com nome acentuado no cabeçalho', async () => {
  const r = await enviarFicha(Buffer.from('Cliente: Ribeira\nData: 2027-01-12\nRecursos: Sala Atlântico\n'), 'Pedido Atlântico.txt');
  assert.strictEqual(r.status, 200);
  const j = await r.json();
  assert.strictEqual(j.nome, 'Pedido Atlântico.txt');
  assert.deepStrictEqual(j.campos, { cliente: 'Ribeira', data: '2027-01-12', recursos: 'Sala Atlântico' });
});

test('ler-ficha: 401 sem chave, 400 sem nome, 415 tipo errado, 413 acima de 20 MB', async () => {
  assert.strictEqual((await enviarFicha(Buffer.from('x'), 'a.txt', '')).status, 401);
  assert.strictEqual((await enviarFicha(Buffer.from('x'), '')).status, 400);
  assert.strictEqual((await enviarFicha(Buffer.from('x'), 'a.exe')).status, 415);
  assert.strictEqual((await enviarFicha(Buffer.alloc(20 * 1000 * 1000 + 1), 'a.pdf')).status, 413);
  const q = await fetch(base + '/api/ler-ficha?nome=f.txt', { method: 'POST', headers: { 'x-api-key': 'chave-de-teste-local' }, body: 'Cliente: Q\n' });
  assert.strictEqual((await q.json()).campos.cliente, 'Q');
});
