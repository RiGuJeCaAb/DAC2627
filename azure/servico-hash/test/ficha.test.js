'use strict';
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('node:zlib');
process.env.DAC_CHAVE_API = 'chave-de-teste-local';
const servidor = require('../server');
const { lerFicha, ErroFicha } = require('../ficha');
const { escreverZip, lerZip, ErroZip } = require('../zip');
const { fichaXlsx, fichaDocx, fichaOdt, fichaPdf } = require('../gerar_fichas');

const VALORES = {
  tipo_pedido: 'Reserva de sala',
  recurso: 'Sala Jardim · 12 lugares',
  data: '22/12/2026',
  hora_inicio: '09:30',
  hora_fim: '12:30',
  pessoas: '15',
  equipamento_extra: 'Ligação HDMI e 15 cadeiras',
  observacoes: 'Disposição em U',
  contacto: 'Carla Dias · 912 000 000'
};
const ESPERADO = {
  tipo_pedido: 'Reserva de sala',
  recurso: 'Sala Jardim · 12 lugares',
  data: '2026-12-22',
  hora_inicio: '09:30',
  hora_fim: '12:30',
  pessoas: 15,
  equipamento_extra: 'Ligação HDMI e 15 cadeiras',
  observacoes: 'Disposição em U',
  contacto: 'Carla Dias · 912 000 000'
};

function confirmarCompleta(r, formato) {
  assert.strictEqual(r.formato, formato);
  assert.deepStrictEqual(r.campos, ESPERADO);
  assert.deepStrictEqual(r.em_falta, []);
  assert.deepStrictEqual(r.avisos, []);
  assert.strictEqual(r.lido, true);
  assert.match(r.sha256, /^[0-9a-f]{64}$/);
}

test('XLSX gerado pela ficha modelo', () => confirmarCompleta(lerFicha('Ficha.xlsx', fichaXlsx(VALORES)), 'xlsx'));
test('DOCX gerado pela ficha modelo', () => confirmarCompleta(lerFicha('Ficha.docx', fichaDocx(VALORES)), 'docx'));
test('ODT gerado pela ficha modelo', () => confirmarCompleta(lerFicha('Ficha.odt', fichaOdt(VALORES)), 'odt'));
test('PDF preenchível sem compressão', () => confirmarCompleta(lerFicha('Ficha.pdf', fichaPdf(VALORES)), 'pdf'));
test('PDF preenchível com campos num fluxo de objetos comprimido', () => {
  const pdf = fichaPdf(VALORES, { comprimir: true });
  assert.ok(!pdf.toString('latin1').includes('/T (recurso)'), 'os campos devem estar comprimidos');
  confirmarCompleta(lerFicha('Ficha.pdf', pdf), 'pdf');
});

test('fichas em branco dão os campos obrigatórios em falta', () => {
  for (const [nome, buf] of [['a.xlsx', fichaXlsx()], ['a.docx', fichaDocx()], ['a.odt', fichaOdt()], ['a.pdf', fichaPdf()]]) {
    const r = lerFicha(nome, buf);
    assert.strictEqual(r.lido, false, nome);
    assert.deepStrictEqual(r.em_falta, ['tipo_pedido', 'recurso', 'data', 'hora_inicio', 'hora_fim'], nome);
  }
});

test('XLSX com strings partilhadas, data em série e hora em fração do Excel', () => {
  const ss = ['Tipo', 'Requisição de equipamento', 'Equipamento', 'Projetor Full HD', 'Data', 'Início', 'Fim'];
  const sharedStrings = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${ss.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`;
  const folha = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
    '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>' +
    '<row r="3"><c r="A3" t="s"><v>4</v></c><c r="B3" s="1"><v>46378</v></c></row>' +
    '<row r="4"><c r="A4" t="s"><v>5</v></c><c r="B4" s="2"><v>0.375</v></c></row>' +
    '<row r="5"><c r="A5" t="s"><v>6</v></c><c r="B5" s="2"><v>0.75</v></c></row></sheetData></worksheet>';
  const buf = escreverZip([
    { nome: 'xl/workbook.xml', dados: '<workbook xmlns:r="r"><sheets><sheet name="Folha" sheetId="1" r:id="rId7"/></sheets></workbook>' },
    { nome: 'xl/_rels/workbook.xml.rels', dados: '<Relationships><Relationship Id="rId7" Type="worksheet" Target="worksheets/folha_x.xml"/></Relationships>' },
    { nome: 'xl/worksheets/folha_x.xml', dados: folha },
    { nome: 'xl/sharedStrings.xml', dados: sharedStrings }
  ]);
  const r = lerFicha('pedido.xlsx', buf);
  assert.deepStrictEqual(r.campos, { tipo_pedido: 'Requisição de equipamento', recurso: 'Projetor Full HD', data: '2026-12-22', hora_inicio: '09:00', hora_fim: '18:00' });
  assert.strictEqual(r.lido, true);
});

test('ODS com células de data e de hora', () => {
  const linha = (a, b) => `<table:table-row><table:table-cell office:value-type="string"><text:p>${a}</text:p></table:table-cell>${b}</table:table-row>`;
  const content = '<office:document-content><office:body><office:spreadsheet><table:table>' +
    linha('Tipo de pedido', '<table:table-cell office:value-type="string"><text:p>Sala</text:p></table:table-cell>') +
    linha('Sala', '<table:table-cell office:value-type="string"><text:p>Auditório</text:p></table:table-cell>') +
    linha('Data', '<table:table-cell office:value-type="date" office:date-value="2027-01-05"><text:p>05/01/27</text:p></table:table-cell>') +
    linha('Hora de início', '<table:table-cell office:value-type="time" office:time-value="PT14H00M00S"><text:p>14:00</text:p></table:table-cell>') +
    linha('Hora de fim', '<table:table-cell office:value-type="time" office:time-value="PT17H30M00S"><text:p>17:30</text:p></table:table-cell>') +
    '</table:table></office:spreadsheet></office:body></office:document-content>';
  const r = lerFicha('pedido.ods', escreverZip([{ nome: 'content.xml', dados: content }]));
  assert.deepStrictEqual(r.campos, { tipo_pedido: 'Reserva de sala', recurso: 'Auditório', data: '2027-01-05', hora_inicio: '14:00', hora_fim: '17:30' });
});

test('DOCX escrito à mão com parágrafos «Campo: valor» e horário numa só linha', () => {
  const p = (t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
  const doc = `<w:document><w:body>${p('Pedido de reserva')}${p('Tipo: reserva de sala')}${p('Sala: Sala Atlântico')}${p('Data: 2026-12-15')}${p('Horário: 9h30 - 12h')}${p('Nº de pessoas: 20')}</w:body></w:document>`;
  const r = lerFicha('carta.docx', escreverZip([{ nome: 'word/document.xml', dados: doc }]));
  assert.deepStrictEqual(r.campos, { tipo_pedido: 'Reserva de sala', recurso: 'Sala Atlântico', data: '2026-12-15', hora_inicio: '09:30', hora_fim: '12:00', pessoas: 20 });
  assert.strictEqual(r.lido, true);
});

test('DOCX com controlos de conteúdo etiquetados', () => {
  const sdt = (tag, v) => `<w:sdt><w:sdtPr><w:tag w:val="${tag}"/></w:sdtPr><w:sdtContent><w:r><w:t>${v}</w:t></w:r></w:sdtContent></w:sdt>`;
  const doc = `<w:document><w:body><w:p>${sdt('tipo_pedido', 'Requisição de equipamento')}${sdt('recurso', 'Portáteis (×6)')}${sdt('data', '10/12/2026')}${sdt('hora_inicio', '10:00')}${sdt('hora_fim', '18:00')}</w:p></w:body></w:document>`;
  const r = lerFicha('f.docx', escreverZip([{ nome: 'word/document.xml', dados: doc }]));
  assert.strictEqual(r.campos.recurso, 'Portáteis (×6)');
  assert.strictEqual(r.lido, true);
});

test('CSV com ponto e vírgula e TXT com dois pontos', () => {
  const csv = '﻿Campo;Valor\nTipo de pedido;Reserva de sala\nRecurso;"Sala Jardim"\nData;22/12/2026\nInício;9:30\nFim;12:30\n';
  assert.strictEqual(lerFicha('p.csv', Buffer.from(csv, 'utf8')).lido, true);
  const txt = 'Tipo de pedido: Requisição de equipamento\r\nRecurso: Kit de som portátil\r\nData: 23/12/2026\r\nInício: 15:00\r\nFim: 16:30\r\n';
  const r = lerFicha('p.txt', Buffer.from(txt, 'latin1'));
  assert.strictEqual(r.campos.tipo_pedido, 'Requisição de equipamento');
  assert.strictEqual(r.lido, true);
});

test('EML multipart com o corpo em quoted-printable', () => {
  const eml = [
    'From: cliente@exemplo.pt', 'To: reservas@exemplo.pt', 'Subject: Pedido', 'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="XYZ"', '', '--XYZ',
    'Content-Type: text/plain; charset="utf-8"', 'Content-Transfer-Encoding: quoted-printable', '',
    'Tipo de pedido: Reserva de sala', 'Recurso: Sala Jardim', 'Data: 22/12/2026', 'In=C3=ADcio: 14:00', 'Fim: 17:00', '',
    '--XYZ', 'Content-Type: text/html', '', '<p>ignorado</p>', '--XYZ--', ''
  ].join('\r\n');
  const r = lerFicha('pedido.eml', Buffer.from(eml, 'latin1'));
  assert.deepStrictEqual(r.campos, { tipo_pedido: 'Reserva de sala', recurso: 'Sala Jardim', data: '2026-12-22', hora_inicio: '14:00', hora_fim: '17:00' });
});

test('valores inválidos dão avisos e a ficha não fica lida', () => {
  const r = lerFicha('p.txt', Buffer.from('Tipo: festa\nRecurso: Sala Jardim\nData: 31/02/2026\nInício: 17:00\nFim: 14:00\nPessoas: muitas\n'));
  assert.strictEqual(r.lido, false);
  assert.deepStrictEqual(r.em_falta, []);
  assert.strictEqual(r.avisos.length, 4);
  assert.ok(r.avisos.some((a) => a.includes('depois da hora de início')));
});

test('imagens e formatos sem leitura dão 415, ficheiros grandes dão 413', () => {
  for (const nome of ['foto.jpg', 'scan.jxl', 'carta.doc', 'mail.msg', 'x.pptx']) {
    assert.throws(() => lerFicha(nome, Buffer.from('x')), (e) => e instanceof ErroFicha && e.status === 415, nome);
  }
  assert.throws(() => lerFicha('programa.exe', Buffer.from('x')), (e) => e.status === 415);
  assert.throws(() => lerFicha('a.txt', Buffer.alloc(20 * 1000 * 1000 + 1)), (e) => e.status === 413);
});

test('ficheiros danificados, cifrados ou bombas ZIP são recusados com 422', () => {
  assert.throws(() => lerFicha('a.docx', Buffer.from('não é zip')), (e) => e.status === 422);
  assert.throws(() => lerFicha('a.pdf', Buffer.from('nada')), (e) => e.status === 422);
  const bomba = escreverZip([{ nome: 'word/document.xml', dados: Buffer.alloc(70 * 1000 * 1000, 0x20) }]);
  assert.ok(bomba.length < 200000);
  assert.throws(() => lerFicha('bomba.docx', bomba), (e) => e.status === 422);
  const cifrado = escreverZip([{ nome: 'word/document.xml', dados: '<w:document/>' }]);
  cifrado.writeUInt16LE(1, cifrado.length - 22 - 46 - 'word/document.xml'.length + 8);
  assert.throws(() => lerFicha('c.docx', cifrado), (e) => e.status === 422 && /palavra-passe/.test(e.message));
  const pdfBomba = Buffer.concat([Buffer.from('%PDF-1.7\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n'), zlib.deflateSync(Buffer.alloc(70 * 1000 * 1000)), Buffer.from('\nendstream\nendobj\n')]);
  assert.throws(() => lerFicha('b.pdf', pdfBomba), (e) => e.status === 422);
});

test('zip: escreve e lê de volta, guardado e comprimido', () => {
  const z = escreverZip([{ nome: 'mimetype', dados: 'abc', guardar: true }, { nome: 'a/b.txt', dados: 'ção'.repeat(1000) }]);
  const m = lerZip(z);
  assert.strictEqual(m.get('mimetype').toString(), 'abc');
  assert.strictEqual(m.get('a/b.txt').toString(), 'ção'.repeat(1000));
  assert.throws(() => lerZip(Buffer.alloc(30)), ErroZip);
});

// ---------- rota HTTP ----------

let base;
test.before(() => new Promise((r) => servidor.listen(0, () => { base = `http://127.0.0.1:${servidor.address().port}`; r(); })));
test.after(() => servidor.close());
const post = (corpo, chave = 'chave-de-teste-local') =>
  fetch(base + '/api/ler-ficha', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': chave }, body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo) });

test('rota /api/ler-ficha de ponta a ponta', async () => {
  const r = await post({ nome: 'Ficha_pedido_GesEventos.docx', conteudo: fichaDocx(VALORES).toString('base64') });
  assert.strictEqual(r.status, 200);
  const j = await r.json();
  assert.strictEqual(j.lido, true);
  assert.deepStrictEqual(j.campos, ESPERADO);
});

test('rota /api/ler-ficha: chave, corpo e formato', async () => {
  assert.strictEqual((await post({ nome: 'a.txt', conteudo: '' }, 'errada')).status, 401);
  assert.strictEqual((await post('não é json')).status, 400);
  assert.strictEqual((await post({ nome: 'a.txt' })).status, 400);
  assert.strictEqual((await post({ nome: 'a.txt', conteudo: '%%%' })).status, 400);
  assert.strictEqual((await post({ nome: 'foto.jpg', conteudo: Buffer.from('x').toString('base64') })).status, 415);
  const j = await (await post({ nome: 'foto.jpg', conteudo: Buffer.from('x').toString('base64') })).json();
  assert.match(j.erro, /gestor/);
});

test('rota /api/ler-ficha recusa corpos acima do limite com 413', async () => {
  const grande = Buffer.alloc(21 * 1000 * 1000, 0x41).toString('base64');
  const r = await post({ nome: 'a.txt', conteudo: grande });
  assert.strictEqual(r.status, 413);
});
