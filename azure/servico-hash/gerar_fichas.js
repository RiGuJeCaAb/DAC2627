'use strict';
// DACEventReq · gera a «Ficha de pedido GesEventos» em XLSX, DOCX, ODT e PDF preenchível, sem dependências.
//   node gerar_fichas.js [pasta]   → escreve as quatro fichas em branco (por omissão em ./fichas)
// As mesmas funções, com valores, produzem fichas preenchidas para os testes de ficha.js.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { escreverZip } = require('./zip');

const CAMPOS = [
  ['tipo_pedido', 'Tipo de pedido', 'Reserva de sala ou Requisição de equipamento'],
  ['recurso', 'Recurso', 'Sala ou equipamento pretendido'],
  ['data', 'Data', 'DD/MM/AAAA'],
  ['hora_inicio', 'Início', 'HH:MM'],
  ['hora_fim', 'Fim', 'HH:MM'],
  ['pessoas', 'Pessoas', 'Número de participantes'],
  ['equipamento_extra', 'Equipamento extra', 'Opcional'],
  ['observacoes', 'Observações', 'Opcional'],
  ['contacto', 'Contacto', 'Nome e telefone de quem estará no local']
];
const TITULO = 'Ficha de pedido GesEventos';
const NOTA = 'Preenche a coluna Valor sem mudar os nomes dos campos. A app DACEventReq lê os dados desta ficha.';
const NOTA_PDF = 'Preenche as caixas e guarda o PDF sem palavra-passe. A app DACEventReq lê os dados desta ficha.';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function fichaXlsx(valores = {}) {
  const linhas = [[TITULO, ''], [NOTA, ''], ['Campo', 'Valor'], ...CAMPOS.map(([k, r]) => [r, valores[k] ?? ''])];
  const celula = (ref, v) => (v === '' ? '' : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`);
  const dados = linhas.map((l, i) => `<row r="${i + 1}">${celula('A' + (i + 1), l[0])}${celula('B' + (i + 1), l[1])}</row>`).join('');
  return escreverZip([
    { nome: '[Content_Types].xml', dados: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
    { nome: '_rels/.rels', dados: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { nome: 'xl/workbook.xml', dados: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Pedido" sheetId="1" r:id="rId1"/></sheets></workbook>' },
    { nome: 'xl/_rels/workbook.xml.rels', dados: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>' },
    { nome: 'xl/worksheets/sheet1.xml', dados: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="24" customWidth="1"/><col min="2" max="2" width="60" customWidth="1"/></cols><sheetData>${dados}</sheetData></worksheet>` }
  ]);
}

function fichaDocx(valores = {}) {
  const par = (t, negrito) => `<w:p><w:r>${negrito ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`;
  const celula = (t, larg, negrito) => `<w:tc><w:tcPr><w:tcW w:w="${larg}" w:type="dxa"/></w:tcPr>${par(t, negrito)}</w:tc>`;
  const borda = '<w:tblBorders>' + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((b) => `<w:${b} w:val="single" w:sz="4" w:color="8C969D"/>`).join('') + '</w:tblBorders>';
  const linhas = [['Campo', 'Valor', true], ...CAMPOS.map(([k, r]) => [r, valores[k] ?? '', false])]
    .map(([a, b, n]) => `<w:tr><w:trPr><w:trHeight w:val="480"/></w:trPr>${celula(a, 3000, true)}${celula(b, 6000, n)}</w:tr>`).join('');
  const corpo = `${par(TITULO, true)}${par(NOTA)}<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/>${borda}</w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="6000"/></w:tblGrid>${linhas}</w:tbl>${par('')}`;
  return escreverZip([
    { nome: '[Content_Types].xml', dados: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
    { nome: '_rels/.rels', dados: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>' },
    { nome: 'word/document.xml', dados: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${corpo}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:right="1418" w:bottom="1418" w:left="1418" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>` }
  ]);
}

function fichaOdt(valores = {}) {
  const linhas = [['Campo', 'Valor'], ...CAMPOS.map(([k, r]) => [r, valores[k] ?? ''])]
    .map(([a, b]) => `<table:table-row><table:table-cell table:style-name="C" office:value-type="string"><text:p>${esc(a)}</text:p></table:table-cell><table:table-cell table:style-name="C" office:value-type="string"><text:p>${esc(b)}</text:p></table:table-cell></table:table-row>`).join('');
  const content = `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" office:version="1.3"><office:automatic-styles><style:style style:name="C" style:family="table-cell"><style:table-cell-properties fo:border="0.5pt solid #8C969D" fo:padding="0.12cm"/></style:style></office:automatic-styles><office:body><office:text><text:h text:outline-level="1">${esc(TITULO)}</text:h><text:p>${esc(NOTA)}</text:p><table:table table:name="Pedido"><table:table-column table:number-columns-repeated="2"/>${linhas}</table:table></office:text></office:body></office:document-content>`;
  return escreverZip([
    { nome: 'mimetype', dados: 'application/vnd.oasis.opendocument.text', guardar: true },
    { nome: 'META-INF/manifest.xml', dados: '<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>' },
    { nome: 'content.xml', dados: content }
  ]);
}

// PDF: texto em UTF-16BE com BOM, para os acentos; cada campo é um campo de texto de formulário com o nome canónico.
function strPdf(s) {
  const b = Buffer.from('﻿' + String(s), 'utf16le');
  for (let i = 0; i + 1 < b.length; i += 2) { const t = b[i]; b[i] = b[i + 1]; b[i + 1] = t; }
  return '<' + b.toString('hex').toUpperCase() + '>';
}
const latin = (s) => '(' + String(s).replace(/[\\()]/g, (c) => '\\' + c) + ')';

// opcoes.comprimir: põe os campos num fluxo de objetos FlateDecode (como fazem o Acrobat e o Word ao exportar).
function fichaPdf(valores = {}, opcoes = {}) {
  const objs = [];
  const n = (corpo) => { objs.push(corpo); return objs.length; };
  const catalogo = n(null);
  const paginas = n(null);
  const fonte = n('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  let conteudo = 'BT /F1 16 Tf 56 790 Td ' + latin(TITULO) + ' Tj ET\nBT /F1 9 Tf 56 772 Td ' + latin(NOTA_PDF) + ' Tj ET\n';
  const camposIds = [];
  const definicoes = [];
  CAMPOS.forEach(([k, r], i) => {
    const y = 730 - i * 40;
    conteudo += `BT /F1 11 Tf 56 ${y + 6} Td ${latin(r)} Tj ET\n0.55 0.59 0.62 RG 200 ${y} 340 22 re S\n`;
    const v = valores[k];
    definicoes.push(`<< /Type /Annot /Subtype /Widget /FT /Tx /T (${k}) /TU ${strPdf(r)} /Rect [200 ${y} 540 ${y + 22}] /F 4 /DA (/Helv 11 Tf 0 g)${v ? ' /V ' + strPdf(v) : ''} /P 0 0 R >>`);
  });
  const fluxo = n(null);
  const pagina = n(null);
  const ids = definicoes.map(() => n(null));
  ids.forEach((id, i) => { camposIds.push(id); objs[id - 1] = definicoes[i].replace('/P 0 0 R', `/P ${pagina} 0 R`); });
  const conteudoBuf = Buffer.from(conteudo, 'latin1');
  objs[fluxo - 1] = { stream: conteudoBuf };
  objs[pagina - 1] = `<< /Type /Page /Parent ${paginas} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fonte} 0 R >> >> /Contents ${fluxo} 0 R /Annots [${camposIds.map((i) => i + ' 0 R').join(' ')}] >>`;
  objs[paginas - 1] = `<< /Type /Pages /Kids [${pagina} 0 R] /Count 1 >>`;
  objs[catalogo - 1] = `<< /Type /Catalog /Pages ${paginas} 0 R /AcroForm << /Fields [${camposIds.map((i) => i + ' 0 R').join(' ')}] /NeedAppearances true /DA (/Helv 11 Tf 0 g) /DR << /Font << /Helv ${fonte} 0 R >> >> >> >>`;

  let saida = Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1');
  const desloc = [];
  const escreverObj = (id, corpo) => {
    desloc[id] = saida.length;
    if (corpo && corpo.stream) {
      const s = corpo.stream;
      const cab = `${id} 0 obj\n<< /Length ${s.length}${corpo.filtro ? ' /Filter /FlateDecode' : ''}${corpo.extra || ''} >>\nstream\n`;
      saida = Buffer.concat([saida, Buffer.from(cab, 'latin1'), s, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
    } else saida = Buffer.concat([saida, Buffer.from(`${id} 0 obj\n${corpo}\nendobj\n`, 'latin1')]);
  };
  if (!opcoes.comprimir) {
    objs.forEach((c, i) => escreverObj(i + 1, c));
    const total = objs.length + 1;
    let xref = `xref\n0 ${total}\n0000000000 65535 f \n`;
    for (let i = 1; i < total; i++) xref += String(desloc[i]).padStart(10, '0') + ' 00000 n \n';
    const inicioXref = saida.length;
    saida = Buffer.concat([saida, Buffer.from(`${xref}trailer\n<< /Size ${total} /Root ${catalogo} 0 R >>\nstartxref\n${inicioXref}\n%%EOF\n`, 'latin1')]);
    return saida;
  }
  // Versão comprimida: campos num /ObjStm e tabela de referências num /XRef (PDF 1.5+).
  const dentro = camposIds;
  let cabecalho = '';
  let corpoObj = '';
  for (const id of dentro) { cabecalho += `${id} ${corpoObj.length} `; corpoObj += objs[id - 1] + '\n'; }
  const objStmDados = Buffer.from(cabecalho + corpoObj, 'latin1');
  const idStm = objs.length + 1;
  const idXref = objs.length + 2;
  objs.forEach((c, i) => { if (!dentro.includes(i + 1)) escreverObj(i + 1, c && c.stream ? { stream: zlib.deflateSync(c.stream), filtro: true } : c); });
  escreverObj(idStm, { stream: zlib.deflateSync(objStmDados), filtro: true, extra: ` /Type /ObjStm /N ${dentro.length} /First ${Buffer.byteLength(cabecalho, 'latin1')}` });
  const inicioXref = saida.length;
  const linhas = [];
  for (let id = 0; id <= idXref; id++) {
    const l = Buffer.alloc(7);
    if (id === 0) { l[0] = 0; l.writeUInt32BE(0, 1); l.writeUInt16BE(65535, 5); }
    else if (dentro.includes(id)) { l[0] = 2; l.writeUInt32BE(idStm, 1); l.writeUInt16BE(dentro.indexOf(id), 5); }
    else { l[0] = 1; l.writeUInt32BE(id === idXref ? inicioXref : desloc[id], 1); l.writeUInt16BE(0, 5); }
    linhas.push(l);
  }
  const xrefDados = zlib.deflateSync(Buffer.concat(linhas));
  const cab = `${idXref} 0 obj\n<< /Type /XRef /Size ${idXref + 1} /W [1 4 2] /Root ${catalogo} 0 R /Filter /FlateDecode /Length ${xrefDados.length} >>\nstream\n`;
  saida = Buffer.concat([saida, Buffer.from(cab, 'latin1'), xrefDados, Buffer.from(`\nendstream\nendobj\nstartxref\n${inicioXref}\n%%EOF\n`, 'latin1')]);
  return saida;
}

module.exports = { CAMPOS, fichaXlsx, fichaDocx, fichaOdt, fichaPdf };

if (require.main === module) {
  const pasta = path.resolve(process.argv[2] || path.join(__dirname, 'fichas'));
  fs.mkdirSync(pasta, { recursive: true });
  const ficheiros = {
    'Ficha_pedido_GesEventos.xlsx': fichaXlsx(),
    'Ficha_pedido_GesEventos.docx': fichaDocx(),
    'Ficha_pedido_GesEventos.odt': fichaOdt(),
    'Ficha_pedido_GesEventos.pdf': fichaPdf()
  };
  for (const [nome, dados] of Object.entries(ficheiros)) {
    fs.writeFileSync(path.join(pasta, nome), dados);
    console.log(`${nome} (${dados.length} bytes)`);
  }
}
