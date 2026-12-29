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
  for (const nome of ['foto.jpg', 'scan.jxl', 'carta.doc', 'x.pptx']) {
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


// ---------- MSG do Outlook e fichas modelo do repositório ----------

function msg(texto) {
  // Ficheiro composto OLE mínimo: setor 0 = FAT, setor 1 = diretório, setores 2.. = corpo (> 4096 bytes, fora do mini-stream).
  const corpo = Buffer.from(texto + ' '.repeat(Math.max(0, 2100 - texto.length)), 'utf16le');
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


test('MSG do Outlook com «Campo: valor» no corpo', () => {
  const texto = Object.entries({ 'Tipo de pedido': VALORES.tipo_pedido, Recurso: VALORES.recurso, Data: VALORES.data, Início: VALORES.hora_inicio, Fim: VALORES.hora_fim,
    Pessoas: VALORES.pessoas, 'Equipamento extra': VALORES.equipamento_extra, Observações: VALORES.observacoes, Contacto: VALORES.contacto }).map(([k, v]) => k + ': ' + v).join('\r\n');
  confirmarCompleta(lerFicha('pedido.msg', msg(texto)), 'msg');
});

test('MSG danificado dá 422 ou fica por ler, nunca erro interno', () => {
  assert.throws(() => lerFicha('mau.msg', Buffer.alloc(600)), (e) => e instanceof ErroFicha && e.status === 422);
  const cortado = msg('Data: 22/12/2026').subarray(0, 1100);
  let r = null;
  try { r = lerFicha('cortado.msg', cortado); } catch (e) { assert.ok(e instanceof ErroFicha, e.message); }
  if (r) assert.strictEqual(r.lido, false);
});

test('MSG malicioso (setor gigante, cadeia cíclica) é recusado sem esgotar memória', () => {
  const base = msg('Data: 22/12/2026');
  const gigante = Buffer.from(base); gigante.writeUInt16LE(24, 30);
  assert.throws(() => lerFicha('g.msg', gigante), (e) => e instanceof ErroFicha && e.status === 422);
  const ciclo = Buffer.from(base); ciclo.writeUInt32LE(2, 512 + 2 * 4); // o setor 2 aponta para si próprio
  assert.throws(() => lerFicha('c.msg', ciclo), (e) => e instanceof ErroFicha && e.status === 422);
  const fatRepetida = Buffer.from(base); fatRepetida.writeUInt32LE(2, 44); fatRepetida.writeUInt32LE(0, 80);
  assert.throws(() => lerFicha('f.msg', fatRepetida), (e) => e instanceof ErroFicha);
});

test('EML: um anexo text/plain não substitui o corpo da mensagem', () => {
  const eml = Buffer.from([
    'Subject: Pedido', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="b"', '',
    '--b', 'Content-Type: text/plain; charset=utf-8', 'Content-Disposition: attachment; filename="outro.txt"', '', 'Data: 01/01/2020', '',
    '--b', 'Content-Type: text/plain; charset=utf-8', '', 'Data: 22/12/2026', '', '--b--', ''
  ].join('\r\n'));
  assert.strictEqual(lerFicha('p.eml', eml).campos.data, '2026-12-22');
});

test('as quatro fichas modelo em fichas/ abrem e vêm em branco', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'fichas'))) {
    const r = lerFicha(f, fs.readFileSync(path.join(__dirname, '..', 'fichas', f)));
    assert.strictEqual(r.lido, false, f);
    assert.strictEqual(r.em_falta.length, 5, f);
  }
});

// ---------- ajustes de 29/12, depois de ler as fichas oficiais preenchidas só com o obrigatório ----------

const DICAS = [['Tipo de pedido (obrigatório)', 'Reserva de sala, Requisição de equipamento ou Sala e equipamento.'], ['Pessoas', 'Número inteiro de pessoas previstas.'],
  ['Equipamento extra', 'Projetor, microfones, mesas… o que precisares além do recurso.'], ['Observações', 'Tudo o que a equipa deva saber.'], ['Contacto', 'Telefone ou e-mail para a equipa falar contigo.']];
const SO_OBRIGATORIOS = [['Campo', 'Valor'], ['Tipo de pedido', 'Requisição de equipamento'], ['Recurso', 'Projetor portátil'], ['Data', '21/01/2027'], ['Início', '10:00'], ['Fim', '12:00'],
  ['Pessoas', ''], ['Equipamento extra', ''], ['Observações', ''], ['Contacto', '']];
const LIDO_SO_OBRIGATORIOS = { tipo_pedido: 'Requisição de equipamento', recurso: 'Projetor portátil', data: '2027-01-21', hora_inicio: '10:00', hora_fim: '12:00' };

test('as dicas de «Como preencher» do Word e do ODT não são respostas', () => {
  const pw = (t) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
  const word = `<w:document><w:body><w:tbl>${SO_OBRIGATORIOS.map(([a, b]) => `<w:tr><w:tc>${pw(a)}</w:tc><w:tc>${pw(b)}</w:tc></w:tr>`).join('')}</w:tbl>${pw('Como preencher')}${DICAS.map(([r, d]) => pw(`${r}: ${d}`)).join('')}</w:body></w:document>`;
  const po = (t) => `<text:p text:style-name="P">${t}</text:p>`;
  const odt = `<office:document-content><office:body><office:text><table:table table:name="Pedido">${SO_OBRIGATORIOS.map(([a, b]) => `<table:table-row><table:table-cell office:value-type="string">${po(a)}</table:table-cell><table:table-cell office:value-type="string">${po(b)}</table:table-cell></table:table-row>`).join('')}</table:table>${po('Como preencher')}${DICAS.map(([r, d]) => po(`${r}: ${d}`)).join('')}</office:text></office:body></office:document-content>`;
  for (const [nome, buf] of [['f.docx', escreverZip([{ nome: 'word/document.xml', dados: word }])], ['f.odt', escreverZip([{ nome: 'content.xml', dados: odt }])]]) {
    const r = lerFicha(nome, buf);
    assert.deepStrictEqual(r.campos, LIDO_SO_OBRIGATORIOS, nome);
    assert.deepStrictEqual(r.avisos, [], nome);
    assert.strictEqual(r.lido, true, nome);
  }
});

test('os parágrafos «Rótulo: valor» continuam a contar para o que a tabela não tem', () => {
  const p = (t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
  const doc = `<w:document><w:body><w:tbl><w:tr><w:tc>${p('Sala')}</w:tc><w:tc>${p('Auditório')}</w:tc></w:tr></w:tbl>${p('Tipo: reserva de sala')}${p('Data: 21/01/2027')}${p('Horário: das 9h30 às 12h')}</w:body></w:document>`;
  const r = lerFicha('f.docx', escreverZip([{ nome: 'word/document.xml', dados: doc }]));
  assert.deepStrictEqual(r.campos, { tipo_pedido: 'Reserva de sala', recurso: 'Auditório', data: '2027-01-21', hora_inicio: '09:30', hora_fim: '12:00' });
  assert.strictEqual(r.lido, true);
});

test('as três opções do tipo de pedido', () => {
  const tipo = (t) => lerFicha('p.txt', Buffer.from(`Tipo de pedido: ${t}\n`)).campos.tipo_pedido;
  assert.deepStrictEqual(['Reserva de sala', 'Requisição de equipamento', 'Sala e equipamento', 'sala', 'reserva', 'requisição', 'material', 'Reserva de equipamento'].map(tipo),
    ['Reserva de sala', 'Requisição de equipamento', 'Sala e equipamento', 'Reserva de sala', 'Reserva de sala', 'Requisição de equipamento', 'Requisição de equipamento', 'Requisição de equipamento']);
});

test('horário escrito por extenso, com «às» e «até»', () => {
  const horas = (t) => { const c = lerFicha('p.txt', Buffer.from(`Horário: ${t}\n`)).campos; return `${c.hora_inicio}-${c.hora_fim}`; };
  for (const t of ['9h30 às 12h', 'das 9h30 às 12h', '9h30 até às 12h', '9:30 a 12:00', '09:30–12:00']) assert.strictEqual(horas(t), '09:30-12:00', t);
});

test('XLSX: uma data com hora à tarde fica no próprio dia', () => {
  const folha = (serie) => '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Data</t></is></c><c r="B1"><v>' + serie + '</v></c></row></sheetData></worksheet>';
  const ler = (serie) => lerFicha('p.xlsx', escreverZip([{ nome: 'xl/workbook.xml', dados: '<workbook><sheets><sheet name="F" sheetId="1"/></sheets></workbook>' }, { nome: 'xl/worksheets/sheet1.xml', dados: folha(serie) }])).campos.data;
  assert.deepStrictEqual([46408, 46408.375, 46408.75].map(ler), ['2027-01-21', '2027-01-21', '2027-01-21']);
});

test('ODT: dois parágrafos na mesma célula ficam separados por um espaço', () => {
  const xml = '<x><table:table><table:table-row><table:table-cell><text:p>Observações</text:p></table:table-cell><table:table-cell><text:p>Mesas em U</text:p><text:p>Água para 40</text:p></table:table-cell></table:table-row></table:table></x>';
  assert.strictEqual(lerFicha('f.odt', escreverZip([{ nome: 'content.xml', dados: xml }])).campos.observacoes, 'Mesas em U Água para 40');
});

test('PDF gravado por acrescento: valem os últimos valores, mesmo com um parêntesis solto no desenho da página', () => {
  const campo = (n, nome, v) => `${n} 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (${nome})${v ? ` /V (${v})` : ''} >>\nendobj\n`;
  const acrescento = (valores) => Buffer.from(Object.entries(valores).map(([k, v], i) => campo(50 + i, k, v)).join('') + 'xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 60 /Prev 0 >>\nstartxref\n0\n%%EOF\n', 'latin1');
  const solto = Buffer.from('90 0 obj\n<< /Length 22 >>\nstream\nBT (sem fecho \\) Tj ET (\nendstream\nendobj\n', 'latin1');
  const primeira = { tipo_pedido: 'Reserva de sala', recurso: 'Sala Jardim', data: '21/01/2027', hora_inicio: '10:00', hora_fim: '12:00' };
  const umaVez = Buffer.concat([fichaPdf(), solto, acrescento(primeira)]);
  assert.deepStrictEqual(lerFicha('f.pdf', umaVez).campos, { tipo_pedido: 'Reserva de sala', recurso: 'Sala Jardim', data: '2027-01-21', hora_inicio: '10:00', hora_fim: '12:00' });
  const duasVezes = Buffer.concat([umaVez, acrescento({ ...primeira, hora_inicio: '14:00', hora_fim: '16:00' })]);
  const r = lerFicha('f.pdf', duasVezes);
  assert.deepStrictEqual([r.campos.hora_inicio, r.campos.hora_fim, r.lido], ['14:00', '16:00', true]);
});

test('Word com as linhas opcionais apagadas: as dicas continuam a não ser respostas', () => {
  const p = (t) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
  const doc = `<w:document><w:body><w:tbl>${SO_OBRIGATORIOS.slice(0, 6).map(([a, b]) => `<w:tr><w:tc>${p(a)}</w:tc><w:tc>${p(b)}</w:tc></w:tr>`).join('')}</w:tbl>${DICAS.map(([r, d]) => p(`${r}: ${d}`)).join('')}</w:body></w:document>`;
  const r = lerFicha('f.docx', escreverZip([{ nome: 'word/document.xml', dados: doc }]));
  assert.deepStrictEqual([r.campos, r.avisos, r.lido], [LIDO_SO_OBRIGATORIOS, [], true]);
});

test('ODS: só conta a primeira folha, como no XLSX', () => {
  const linha = (a, b) => `<table:table-row><table:table-cell office:value-type="string"><text:p>${a}</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>${b}</text:p></table:table-cell></table:table-row>`;
  const xml = `<office:spreadsheet><table:table table:name="Pedido">${linha('Tipo de pedido', 'Reserva de sala')}${linha('Recurso', '')}</table:table><table:table table:name="Listas">${linha('Recurso', 'Lote')}</table:table></office:spreadsheet>`;
  const r = lerFicha('f.ods', escreverZip([{ nome: 'content.xml', dados: xml }]));
  assert.strictEqual(r.campos.recurso, undefined);
  assert.ok(r.em_falta.includes('recurso'));
});

test('PDF com a ficha preenchida e uma em branco juntas: vale a preenchida', () => {
  const campo = (n, nome, v) => `${n} 0 obj\n<< /FT /Tx /T (${nome})${v ? ` /V (${v})` : ''} >>\nendobj\n`;
  const nomes = { tipo_pedido: 'Reserva de sala', recurso: 'Sala Jardim', data: '21/01/2027', hora_inicio: '10:00', hora_fim: '12:00' };
  const gravacao = (copias) => copias.map((vals, k) => Object.keys(nomes).map((n, i) => campo(10 * (k + 1) + i, n, vals[n])).join('')).join('') + 'startxref\n0\n%%EOF\n';
  const juntas = '%PDF-1.7\n' + gravacao([nomes, {}]);
  assert.strictEqual(lerFicha('f.pdf', Buffer.from(juntas, 'latin1')).lido, true);
  // numa gravação posterior, um campo apagado fica mesmo apagado
  const apagado = lerFicha('f.pdf', Buffer.from(juntas + gravacao([{ ...nomes, recurso: '' }]), 'latin1'));
  assert.deepStrictEqual(apagado.em_falta, ['recurso']);
});

test('PDF com os campos num fluxo de objetos sem compressão', () => {
  const dentro = Object.entries({ tipo_pedido: 'Reserva de sala', recurso: 'Sala Jardim', data: '21/01/2027', hora_inicio: '10:00', hora_fim: '12:00' }).map(([n, v]) => `<< /FT /Tx /T (${n}) /V (${v}) >>`).join('\n');
  const pdf = `%PDF-1.7\n5 0 obj\n<< /Type /ObjStm /N 5 /First 0 /Length ${dentro.length} >>\nstream\n${dentro}\nendstream\nendobj\nstartxref\n0\n%%EOF\n`;
  assert.strictEqual(lerFicha('f.pdf', Buffer.from(pdf, 'latin1')).lido, true);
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

const enviarBinario = (buf, nome, chave = 'chave-de-teste-local') =>
  fetch(base + '/api/ler-ficha', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-api-key': chave, ...(nome ? { 'x-nome-ficheiro': encodeURIComponent(nome) } : {}) }, body: buf });

test('rota /api/ler-ficha com o ficheiro em binário (ação HTTP do Power Automate)', async () => {
  const r = await enviarBinario(fichaXlsx(VALORES), 'Ficha de pedido · Março.xlsx');
  assert.strictEqual(r.status, 200);
  const j = await r.json();
  assert.strictEqual(j.lido, true);
  assert.deepStrictEqual(j.campos, ESPERADO);
  const q = await fetch(base + '/api/ler-ficha?nome=f.odt', { method: 'POST', headers: { 'x-api-key': 'chave-de-teste-local' }, body: fichaOdt(VALORES) });
  assert.strictEqual((await q.json()).lido, true);
});

test('rota /api/ler-ficha em binário: 401, 400 sem nome, 415, 413', async () => {
  assert.strictEqual((await enviarBinario(Buffer.from('x'), 'a.txt', '')).status, 401);
  assert.strictEqual((await enviarBinario(Buffer.from('x'), '')).status, 400);
  assert.strictEqual((await enviarBinario(Buffer.from('x'), 'a.exe')).status, 415);
  assert.strictEqual((await enviarBinario(Buffer.alloc(20 * 1000 * 1000 + 1), 'a.pdf')).status, 413);
});
