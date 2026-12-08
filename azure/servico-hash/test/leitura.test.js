'use strict';
// Testes da leitura da Ficha de pedido. Os ficheiros de exemplo são construídos em memória (sem binários no repositório).
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('node:zlib');
const { lerFicha, nifValido } = require('../leitura');

// ---------- construtores de ficheiros de exemplo ----------
function crc32(buf) {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}

function zip(ficheiros) {
  const locais = []; const centrais = []; let off = 0;
  for (const [nome, texto] of Object.entries(ficheiros)) {
    const dados = Buffer.from(texto, 'utf8'); const comp = zlib.deflateRawSync(dados); const n = Buffer.from(nome);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(8, 8);
    l.writeUInt32LE(crc32(dados), 14); l.writeUInt32LE(comp.length, 18); l.writeUInt32LE(dados.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc32(dados), 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(dados.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    locais.push(l, n, comp); centrais.push(c, n); off += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(centrais); const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(centrais.length / 2, 8); fim.writeUInt16LE(centrais.length / 2, 10);
  fim.writeUInt32LE(cd.length, 12); fim.writeUInt32LE(off, 16);
  return Buffer.concat([...locais, cd, fim]);
}

const FICHA = [['Cliente', 'Associação Cultural Ribeira & Filhos'], ['NIF', '501964843'], ['E-mail', 'eventos@ribeira.pt'],
  ['Tipo de pedido', 'Conferência'], ['Recurso(s)', 'Sala Atlântico, projetor'], ['Data', '2027-01-12'], ['Hora de início', '09:00'],
  ['Hora de fim', '13:00'], ['N.º de participantes', '80']];
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

function docx() {
  const linhas = FICHA.map(([r, v]) => `<w:tr><w:tc><w:p><w:r><w:t>${esc(r)}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t xml:space="preserve">${esc(v)}</w:t></w:r></w:p></w:tc></w:tr>`).join('');
  return zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': `<w:document><w:body><w:p><w:r><w:t>Ficha de pedido</w:t></w:r></w:p><w:tbl>${linhas}</w:tbl><w:p><w:r><w:t>Observações: </w:t></w:r><w:r><w:t>Coffee break às 11h</w:t></w:r></w:p></w:body></w:document>` });
}

function odt() {
  const linhas = FICHA.map(([r, v]) => `<table:table-row><table:table-cell><text:p>${esc(r)}</text:p></table:table-cell><table:table-cell><text:p>${esc(v)}</text:p></table:table-cell></table:table-row>`).join('');
  return zip({ mimetype: 'application/vnd.oasis.opendocument.text', 'content.xml': `<office:document-content><office:body><office:text><table:table>${linhas}</table:table></office:text></office:body></office:document-content>` });
}

function xlsx() {
  const ss = FICHA.flat();
  const linhas = FICHA.map((_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>${2 * i}</v></c><c r="B${i + 1}" t="s"><v>${2 * i + 1}</v></c></row>`).join('');
  return zip({ 'xl/sharedStrings.xml': `<sst>${ss.map((s) => `<si><t>${esc(s)}</t></si>`).join('')}</sst>`, 'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${linhas}</sheetData></worksheet>` });
}

const utf16be = (s) => { const b = Buffer.from('﻿' + s, 'utf16le'); for (let i = 0; i < b.length; i += 2) { const t = b[i]; b[i] = b[i + 1]; b[i + 1] = t; } return '<' + b.toString('hex') + '>'; };

function pdfSimples() {
  const campos = FICHA.map(([r, v], i) => `${10 + i} 0 obj\n<< /FT /Tx /T (${r.replace(/[()\\]/g, '\\$&')}) /V ${i === 0 ? utf16be(v) : `(${v})`} >>\nendobj\n`).join('');
  return Buffer.from(`%PDF-1.7\n1 0 obj\n<< /Type /Catalog /AcroForm << /Fields [] >> >>\nendobj\n${campos}trailer\n<< /Root 1 0 R >>\n%%EOF\n`, 'latin1');
}

function pdfComprimido() {
  // Campos dentro de um fluxo de objetos /ObjStm comprimido, como fazem o Word e o Acrobat atuais.
  const corpo = FICHA.map(([r, v]) => `<< /FT /Tx /T (${r}) /V (${v}) >>`).join('\n');
  const comp = zlib.deflateSync(Buffer.from(corpo, 'latin1'));
  return Buffer.concat([Buffer.from(`%PDF-1.7\n5 0 obj\n<< /Type /ObjStm /N 9 /First 0 /Filter /FlateDecode /Length ${comp.length} >>\nstream\n`, 'latin1'), comp, Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1')]);
}

function eml() {
  return Buffer.from([
    'From: Ribeira <eventos@ribeira.pt>', 'To: reservas@gesventos.pt', 'Subject: Pedido de sala',
    'MIME-Version: 1.0', 'Content-Type: multipart/alternative; boundary="xyz"', '',
    '--xyz', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '',
    'Bom dia,', '', 'Cliente: Associa=C3=A7=C3=A3o Cultural Ribeira', 'Data: 2027-01-12', 'Recursos: Sala Atl=C3=A2ntico', 'Participantes: 80', '',
    '--xyz', 'Content-Type: text/html; charset=utf-8', '', '<p>HTML</p>', '--xyz--', '',
  ].join('\r\n'), 'latin1');
}

function msg() {
  // Ficheiro composto OLE mínimo: setor 0 = FAT, setor 1 = diretório, setores 2.. = corpo (> 4096 bytes, fora do mini-stream).
  const texto = 'Cliente: Associação Cultural Ribeira\r\nData: 2027-01-12\r\nRecursos: Sala Atlântico\r\n' + ' '.repeat(2100);
  const corpo = Buffer.from(texto, 'utf16le');
  const nSet = Math.ceil(corpo.length / 512);
  const cab = Buffer.alloc(512, 0);
  cab.writeUInt32LE(0xe011cfd0, 0); cab.writeUInt32LE(0xe11ab1a1, 4); cab.writeUInt16LE(0x3e, 24); cab.writeUInt16LE(3, 26); cab.writeUInt16LE(0xfffe, 28);
  cab.writeUInt16LE(9, 30); cab.writeUInt16LE(6, 32); cab.writeUInt32LE(1, 44); cab.writeUInt32LE(1, 48); cab.writeUInt32LE(4096, 56);
  cab.writeUInt32LE(0xfffffffe, 60); cab.writeUInt32LE(0xfffffffe, 68);
  for (let i = 0; i < 109; i++) cab.writeUInt32LE(i === 0 ? 0 : 0xffffffff, 76 + i * 4);
  const fat = Buffer.alloc(512, 0xff);
  fat.writeUInt32LE(0xfffffffd, 0); fat.writeUInt32LE(0xfffffffe, 4);
  for (let i = 0; i < nSet; i++) fat.writeUInt32LE(i === nSet - 1 ? 0xfffffffe : 3 + i, (2 + i) * 4);
  const dir = Buffer.alloc(512, 0);
  const entrada = (i, nome, tipo, ini, tam) => {
    const o = i * 128; const n = Buffer.from(nome + '\0', 'utf16le'); n.copy(dir, o);
    dir.writeUInt16LE(n.length, o + 64); dir[o + 66] = tipo; dir.writeUInt32LE(0xffffffff, o + 68); dir.writeUInt32LE(0xffffffff, o + 72); dir.writeUInt32LE(0xffffffff, o + 76);
    dir.writeUInt32LE(ini, o + 116); dir.writeUInt32LE(tam, o + 120);
  };
  entrada(0, 'Root Entry', 5, 0xfffffffe, 0);
  entrada(1, '__substg1.0_1000001F', 2, 2, corpo.length);
  dir.writeUInt32LE(1, 76); // filho da raiz
  const dados = Buffer.alloc(nSet * 512); corpo.copy(dados);
  return Buffer.concat([cab, fat, dir, dados]);
}

// ---------- testes ----------
test('NIF: dígito de controlo', () => {
  assert.ok(nifValido('501964843'));
  assert.ok(!nifValido('501964844'));
  assert.ok(!nifValido('12345'));
});

for (const [nome, gerar] of [['ficha.docx', docx], ['ficha.odt', odt], ['ficha.xlsx', xlsx], ['ficha.pdf', pdfSimples], ['ficha-moderna.pdf', pdfComprimido]]) {
  test(`lê a ficha em ${nome}`, () => {
    const r = lerFicha(gerar(), nome);
    assert.strictEqual(r.lido, true, JSON.stringify(r.avisos));
    assert.strictEqual(r.campos.cliente, 'Associação Cultural Ribeira & Filhos');
    assert.strictEqual(r.campos.nif, '501964843');
    assert.strictEqual(r.campos.recursos, 'Sala Atlântico, projetor');
    assert.strictEqual(r.campos.data, '2027-01-12');
    assert.strictEqual(r.campos.inicio, '09:00');
    assert.strictEqual(r.campos.participantes, '80');
    assert.strictEqual(r.campos.tipoPedido, 'Conferência');
    assert.deepStrictEqual(r.avisos, []);
    assert.match(r.sha256, /^[0-9a-f]{64}$/);
  });
}

test('DOCX: parágrafo «Campo: valor» fora da tabela', () => {
  assert.strictEqual(lerFicha(docx(), 'f.docx').campos.observacoes, 'Coffee break às 11h');
});

test('TXT e CSV', () => {
  const txt = lerFicha(Buffer.from('Cliente: Ribeira\nData: 2027-01-12\nSala: Atlântico\n'), 'pedido.txt');
  assert.deepStrictEqual([txt.campos.cliente, txt.campos.data, txt.campos.recursos], ['Ribeira', '2027-01-12', 'Atlântico']);
  const csv = lerFicha(Buffer.from('Campo;Valor\r\nCliente;"Ribeira; Lda"\r\nData;2027-01-12\r\nRecursos;Sala Atlântico\r\n'), 'pedido.csv');
  assert.strictEqual(csv.campos.data, '2027-01-12');
  assert.strictEqual(csv.campos.recursos, 'Sala Atlântico');
  const latin1 = lerFicha(Buffer.from('Cliente: Associação\nData: 1/1\nRecursos: Sala\n', 'latin1'), 'antigo.txt');
  assert.strictEqual(latin1.campos.cliente, 'Associação');
});

test('EML multipart com quoted-printable', () => {
  const r = lerFicha(eml(), 'pedido.eml');
  assert.strictEqual(r.campos.cliente, 'Associação Cultural Ribeira');
  assert.strictEqual(r.campos.recursos, 'Sala Atlântico');
  assert.strictEqual(r.campos.participantes, '80');
});

test('MSG do Outlook (OLE)', () => {
  const r = lerFicha(msg(), 'pedido.msg');
  assert.strictEqual(r.campos.cliente, 'Associação Cultural Ribeira');
  assert.strictEqual(r.campos.recursos, 'Sala Atlântico');
});

test('imagens não são lidas e ficam para o gestor', () => {
  const r = lerFicha(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'foto.JPG');
  assert.strictEqual(r.lido, false);
  assert.strictEqual(r.formato, 'jpg');
  assert.match(r.avisos[0], /gestor/);
});

test('PDF sem formulário e ficheiro danificado dão aviso, não erro', () => {
  const pdf = lerFicha(Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Page >>\nendobj\n'), 'digitalizado.pdf');
  assert.strictEqual(pdf.lido, false);
  assert.match(pdf.avisos[0], /digitalizado/);
  const docxMau = lerFicha(Buffer.from('isto não é um zip'), 'mau.docx');
  assert.strictEqual(docxMau.lido, false);
  assert.match(docxMau.avisos[0], /ZIP/);
});

test('avisa campos em falta, NIF e e-mail inválidos', () => {
  const r = lerFicha(Buffer.from('Cliente: X\nNIF: 123456780\nE-mail: sem-arroba\n'), 'p.txt');
  assert.ok(r.avisos.some((a) => /Campos em falta: data, recursos/.test(a)));
  assert.ok(r.avisos.some((a) => /NIF/.test(a)));
  assert.ok(r.avisos.some((a) => /e-mail/.test(a)));
});

test('tipo não admitido devolve 415 e ficheiro grande 413', () => {
  assert.throws(() => lerFicha(Buffer.from('MZ'), 'virus.exe'), (e) => e.status === 415);
  assert.throws(() => lerFicha(Buffer.alloc(20 * 1000 * 1000 + 1), 'grande.pdf'), (e) => e.status === 413);
});

test('bomba de compressão é travada', () => {
  const bomba = zip({ 'word/document.xml': '<w:p>' + 'a'.repeat(60 * 1000 * 1000) + '</w:p>' });
  const r = lerFicha(bomba, 'bomba.docx');
  assert.strictEqual(r.lido, false);
  assert.match(r.avisos[0], /Não foi possível ler/);
});
