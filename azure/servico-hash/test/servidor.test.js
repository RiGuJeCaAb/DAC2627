'use strict';
const test = require('node:test');
const assert = require('node:assert');
process.env.DAC_CHAVE_API = 'chave-de-teste-local';
const servidor = require('../server');
const { lerFichaNoFio } = require('../ficha_fio');
const { escreverZip } = require('../zip');
const { fichaDocx } = require('../gerar_fichas');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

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
  const h = await (await post('/api/hash', { password: 'Revisao-2026-segura' })).json();
  assert.strictEqual(h.iteracoes, 600000);
  assert.ok(!JSON.stringify(h).includes('Revisao-2026-segura'));
  const ok = await (await post('/api/verificar', { password: 'Revisao-2026-segura', salt: h.salt, hash: h.hash, iteracoes: h.iteracoes })).json();
  const ko = await (await post('/api/verificar', { password: 'revisao-2026-segura', salt: h.salt, hash: h.hash, iteracoes: h.iteracoes })).json();
  assert.deepStrictEqual([ok.valido, ko.valido], [true, false]);
});

test('password curta e corpo inválido devolvem 400', async () => {
  assert.strictEqual((await post('/api/hash', { password: 'curta' })).status, 400);
  assert.strictEqual((await post('/api/hash', { password: 'catorze-carat' + 'e' })).status, 400);
  const r = await fetch(base + '/api/hash', { method: 'POST', headers: { 'x-api-key': 'chave-de-teste-local' }, body: 'não é json' });
  assert.strictEqual(r.status, 400);
});

// Um DOCX com menos de 1 kB e muitas marcas por fechar faz a leitura crescer com o quadrado do número de marcas.
const demorado = () => escreverZip([{ nome: 'word/document.xml', dados: '<w:document>' + '<w:sdt>'.repeat(100000) + '</w:document>' }]);

test('uma ficha que demora demasiado é recusada com 422 e não para o resto do serviço', async () => {
  const inicio = Date.now();
  const leitura = assert.rejects(lerFichaNoFio('a.docx', demorado(), 1000), (e) => e.status === 422 && /demasiado tempo/.test(e.message));
  await new Promise((r) => setTimeout(r, 200));
  assert.strictEqual((await fetch(base + '/api/estado')).status, 200);
  assert.ok(Date.now() - inicio < 900, 'o serviço respondeu enquanto a ficha era lida');
  await leitura;
  assert.ok(Date.now() - inicio < 3000);
});

test('um PDF pequeno com milhões de parêntesis por fechar não esgota a memória', () => {
  // Num processo à parte, para medir só esta leitura. Antes de saltar as cadeias sem as descodificar passava de 1,5 GB.
  const programa = "const z = require('node:zlib'); const { lerFicha } = require(process.argv[1]);" +
    "const d = z.deflateSync(Buffer.alloc(50000000, '('));" +
    "lerFicha('a.pdf', Buffer.concat([Buffer.from('%PDF-1.7\\n1 0 obj\\n<< /Type /ObjStm /Filter /FlateDecode /Length ' + d.length + ' >>\\nstream\\n'), d, Buffer.from('\\nendstream\\nendobj\\n%%EOF\\n')]));" +
    "console.log(Math.round(process.resourceUsage().maxRSS / 1024));";
  const r = spawnSync(process.execPath, ['-e', programa, path.join(__dirname, '..', 'ficha.js')], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(Number(r.stdout) < 600, `pico de ${r.stdout.trim()} MB`);
});

test('a leitura no fio dá o mesmo que a leitura direta, também nos ficheiros grandes', async () => {
  const pequena = fichaDocx({ tipo_pedido: 'Reserva de sala', recurso: 'Sala Jardim', data: '21/01/2027', hora_inicio: '09:30', hora_fim: '12:30' });
  assert.strictEqual((await lerFichaNoFio('a.docx', pequena)).lido, true);
  const txt = Buffer.concat([Buffer.from('Tipo: Reserva de sala\nRecurso: Sala\nData: 21/01/2027\nInício: 9:00\nFim: 10:00\n'), Buffer.alloc(3 * 1000 * 1000, 0x0a)]);
  const tamanho = txt.length; // o ficheiro grande passa para o fio sem cópia e a memória deixa de estar aqui
  const r = await lerFichaNoFio('a.txt', txt);
  assert.deepStrictEqual([r.lido, r.tamanho], [true, tamanho]);
  await assert.rejects(lerFichaNoFio('a.jpg', Buffer.from('x')), (e) => e.status === 415);
});
