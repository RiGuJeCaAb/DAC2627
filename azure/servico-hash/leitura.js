'use strict';
// APP DACEventReq · leitura da «Ficha de pedido» (sem dependências, só módulos do Node).
// Recebe os bytes de um ficheiro e o nome, devolve os campos reconhecidos da ficha.
//   DOCX, ODT, XLSX  → ZIP + XML (tabela de duas colunas ou parágrafos «Campo: valor»)
//   PDF              → campos de formulário preenchível (AcroForm /T e /V), incluindo fluxos FlateDecode
//   TXT, CSV         → linhas «Campo: valor» ou duas colunas separadas por ; , ou tabulação
//   EML              → corpo de texto da mensagem (MIME, quoted-printable, base64)
//   MSG              → corpo de texto da mensagem do Outlook (ficheiro composto OLE/CFB)
// Imagens, PDF digitalizados e restantes tipos admitidos não são lidos: ficam para o gestor.
// O conteúdo do ficheiro nunca é escrito nos registos.
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const MAX_FICHEIRO = 20 * 1000 * 1000; // 20 MB, em unidades SI como o controlo de anexos do Power Apps
const MAX_DESCOMPRIMIDO = 50 * 1000 * 1000; // limite por entrada ZIP ou fluxo PDF (contra «bombas» de compressão)

const ADMITIDOS = ['pdf', 'jpg', 'jpeg', 'png', 'gif', 'tif', 'tiff', 'heic', 'webp', 'jxl', 'doc', 'docx', 'rtf',
  'xlsx', 'pptx', 'odt', 'ods', 'odp', 'txt', 'csv', 'msg', 'eml'];
const LIDOS = ['docx', 'odt', 'xlsx', 'pdf', 'txt', 'csv', 'eml', 'msg'];

// Rótulos da ficha (sem acentos, minúsculas) → nome normalizado do campo.
const ROTULOS = {
  cliente: 'cliente', 'nome do cliente': 'cliente', entidade: 'cliente', empresa: 'cliente', 'nome / entidade': 'cliente',
  nif: 'nif', contribuinte: 'nif', 'numero de contribuinte': 'nif', 'no de contribuinte': 'nif',
  contacto: 'contacto', 'pessoa de contacto': 'contacto', responsavel: 'contacto',
  email: 'email', 'e-mail': 'email', 'endereco de e-mail': 'email', 'correio eletronico': 'email',
  telefone: 'telefone', telemovel: 'telefone', 'contacto telefonico': 'telefone',
  'tipo de pedido': 'tipoPedido', tipo: 'tipoPedido', 'tipo de evento': 'tipoPedido',
  recurso: 'recursos', recursos: 'recursos', 'recurso(s)': 'recursos', sala: 'recursos', salas: 'recursos',
  equipamento: 'equipamentos', equipamentos: 'equipamentos', 'equipamento(s)': 'equipamentos',
  data: 'data', 'data do evento': 'data', 'data pretendida': 'data',
  inicio: 'inicio', 'hora de inicio': 'inicio', 'hora inicio': 'inicio', de: 'inicio',
  fim: 'fim', 'hora de fim': 'fim', 'hora fim': 'fim', ate: 'fim',
  participantes: 'participantes', 'no de participantes': 'participantes', 'numero de participantes': 'participantes', pessoas: 'participantes',
  observacoes: 'observacoes', notas: 'observacoes', comentarios: 'observacoes',
};

function extensao(nome) {
  const m = /\.([a-z0-9]+)$/i.exec(String(nome || ''));
  return m ? m[1].toLowerCase() : '';
}

function normalizarRotulo(t) {
  return String(t).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[º°ª]/g, 'o').replace(/\./g, '').replace(/\s+/g, ' ').replace(/[:*\s]+$/, '').trim();
}

// Junta pares (rótulo, valor) num objeto de campos reconhecidos. Rótulos desconhecidos vão para «outros».
function mapear(pares) {
  const campos = {};
  const outros = {};
  for (const [rotulo, valorBruto] of pares) {
    const valor = String(valorBruto ?? '').replace(/\s+/g, ' ').trim();
    const r = String(rotulo ?? '').trim();
    if (!r || !valor) continue;
    const chave = ROTULOS[normalizarRotulo(r)];
    if (chave) { if (!(chave in campos)) campos[chave] = valor; } else if (Object.keys(outros).length < 50) outros[r.slice(0, 80)] = valor.slice(0, 500);
  }
  return { campos, outros };
}

// «Campo: valor» por linha.
function paresDeLinhas(linhas) {
  const pares = [];
  for (const l of linhas) {
    const m = /^\s*([^:\n]{1,60}?)\s*:\s*(.+)$/.exec(l);
    if (m) pares.push([m[1], m[2]]);
  }
  return pares;
}

// ---------- XML ----------
function decodificarEntidades(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => {
    const k = e.toLowerCase();
    if (k === 'amp') return '&'; if (k === 'lt') return '<'; if (k === 'gt') return '>';
    if (k === 'quot') return '"'; if (k === 'apos') return "'";
    const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isFinite(n) && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });
}

// ---------- ZIP (DOCX, ODT, XLSX) ----------
function lerZip(buf) {
  let fimCd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { fimCd = i; break; }
  }
  if (fimCd < 0) throw new Error('O ficheiro não é um ZIP válido (DOCX, ODT e XLSX são ZIP).');
  const total = buf.readUInt16LE(fimCd + 10);
  let p = buf.readUInt32LE(fimCd + 16);
  const entradas = new Map();
  for (let i = 0; i < total && p + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const metodo = buf.readUInt16LE(p + 10);
    const tamComp = buf.readUInt32LE(p + 20);
    const nLen = buf.readUInt16LE(p + 28); const eLen = buf.readUInt16LE(p + 30); const cLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const nome = buf.toString('utf8', p + 46, p + 46 + nLen);
    entradas.set(nome, { metodo, tamComp, local });
    p += 46 + nLen + eLen + cLen;
  }
  return {
    nomes: () => [...entradas.keys()],
    ler(nome) {
      const e = entradas.get(nome);
      if (!e || e.local + 30 > buf.length || buf.readUInt32LE(e.local) !== 0x04034b50) return null;
      const ini = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
      const dados = buf.subarray(ini, ini + e.tamComp);
      if (e.metodo === 0) return dados.toString('utf8');
      if (e.metodo === 8) return zlib.inflateRawSync(dados, { maxOutputLength: MAX_DESCOMPRIMIDO }).toString('utf8');
      throw new Error('Método de compressão ZIP não suportado.');
    },
  };
}

// Tabela genérica: linhas → células → texto. Devolve pares (1.ª célula, 2.ª célula) e o texto dos parágrafos.
function lerTabelasEParagrafos(xml, tagLinha, tagCelula, tagParagrafo, tagTexto) {
  const pares = [];
  const reLinha = new RegExp(`<${tagLinha}[\\s>][\\s\\S]*?</${tagLinha}>`, 'g');
  const reCelula = new RegExp(`<${tagCelula}(?:\\s[^>]*)?(?:/>|>[\\s\\S]*?</${tagCelula}>)`, 'g');
  const textoDe = (frag) => {
    const paras = frag.match(new RegExp(`<${tagParagrafo}[\\s>/][\\s\\S]*?(?:</${tagParagrafo}>|/>)`, 'g')) || [frag];
    return paras.map((pp) => decodificarEntidades(tagTexto ? (pp.match(tagTexto) || []).map((t) => t.replace(/<[^>]+>/g, '')).join('') : pp.replace(/<[^>]+>/g, ''))).join('\n').trim();
  };
  for (const linha of xml.match(reLinha) || []) {
    const celulas = (linha.match(reCelula) || []).map(textoDe);
    if (celulas.length >= 2) pares.push([celulas[0], celulas.slice(1).filter(Boolean).join(' ')]);
  }
  const semTabelas = xml.replace(reLinha, '');
  const linhas = (semTabelas.match(new RegExp(`<${tagParagrafo}[\\s>][\\s\\S]*?</${tagParagrafo}>`, 'g')) || []).map(textoDe);
  return pares.concat(paresDeLinhas(linhas));
}

function lerDocx(buf) {
  const xml = lerZip(buf).ler('word/document.xml');
  if (!xml) throw new Error('DOCX sem word/document.xml.');
  return lerTabelasEParagrafos(xml, 'w:tr', 'w:tc', 'w:p', /<w:t(?:\s[^>]*)?>[^<]*<\/w:t>/g);
}

function lerOdt(buf) {
  const xml = lerZip(buf).ler('content.xml');
  if (!xml) throw new Error('ODT sem content.xml.');
  // No ODT o texto está diretamente dentro de <text:p>, possivelmente com <text:span>: tiram-se as marcas.
  const limpo = xml.replace(/<text:(?:s|tab|line-break)(?:\s[^>]*)?\/>/g, ' ');
  return lerTabelasEParagrafos(limpo, 'table:table-row', 'table:table-cell', 'text:p', null);
}

function lerXlsx(buf) {
  const zip = lerZip(buf);
  const partilhadas = [];
  const ss = zip.ler('xl/sharedStrings.xml');
  if (ss) for (const si of ss.match(/<si>[\s\S]*?<\/si>/g) || []) partilhadas.push(decodificarEntidades((si.match(/<t(?:\s[^>]*)?>[^<]*<\/t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join('')));
  const folha = zip.nomes().filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()[0];
  const xml = folha && zip.ler(folha);
  if (!xml) throw new Error('XLSX sem folhas.');
  const valorCelula = (c) => {
    const tipo = (/\st="([^"]+)"/.exec(c) || [])[1];
    if (tipo === 'inlineStr') return decodificarEntidades(((/<t[^>]*>([^<]*)<\/t>/.exec(c)) || [])[1] || '');
    const v = ((/<v>([^<]*)<\/v>/.exec(c)) || [])[1];
    if (v === undefined) return '';
    return tipo === 's' ? (partilhadas[Number(v)] ?? '') : decodificarEntidades(v);
  };
  const pares = [];
  for (const linha of xml.match(/<row[\s>][\s\S]*?<\/row>/g) || []) {
    const cel = (linha.match(/<c\s[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || []).map(valorCelula).filter((x) => x !== '');
    if (cel.length >= 2) pares.push([cel[0], cel.slice(1).join(' ')]);
  }
  return pares;
}

// ---------- PDF (AcroForm) ----------
function lerStringPdf(s, i) {
  // s[i] === '(' ; devolve [texto, próximo índice]
  let prof = 1; let j = i + 1; const bytes = [];
  while (j < s.length && prof > 0) {
    const c = s.charCodeAt(j);
    if (c === 0x5c) { // barra invertida
      const d = s[j + 1];
      const mapa = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
      if (d in mapa) { bytes.push(mapa[d]); j += 2; continue; }
      if (/[0-7]/.test(d)) { const m = /^[0-7]{1,3}/.exec(s.slice(j + 1, j + 4))[0]; bytes.push(parseInt(m, 8) & 0xff); j += 1 + m.length; continue; }
      if (d === '\r' || d === '\n') { j += (d === '\r' && s[j + 2] === '\n') ? 3 : 2; continue; }
      j += 1; continue;
    }
    if (c === 0x28) prof++;
    if (c === 0x29 && --prof === 0) break;
    bytes.push(c & 0xff); j++;
  }
  return [textoPdf(Buffer.from(bytes)), j + 1];
}

function textoPdf(b) {
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) { // UTF-16BE com BOM
    const t = Buffer.alloc(b.length - 2);
    for (let k = 2; k + 1 < b.length; k += 2) { t[k - 2] = b[k + 1]; t[k - 1] = b[k]; }
    return t.toString('utf16le');
  }
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return b.subarray(3).toString('utf8');
  return b.toString('latin1'); // PDFDocEncoding coincide com Latin-1 nos caracteres portugueses
}

function lerValorPdf(s, i) {
  while (i < s.length && /\s/.test(s[i])) i++;
  if (s[i] === '(') return lerStringPdf(s, i);
  if (s[i] === '<' && s[i + 1] !== '<') {
    const f = s.indexOf('>', i);
    const hex = s.slice(i + 1, f).replace(/[^0-9a-f]/gi, '');
    return [textoPdf(Buffer.from(hex.length % 2 ? hex + '0' : hex, 'hex')), f + 1];
  }
  if (s[i] === '/') { const m = /^\/([^\s/<>[\]()]+)/.exec(s.slice(i)); return m ? [m[1].replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), i + m[0].length] : [null, i]; }
  return [null, i];
}

function lerPdf(buf) {
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('O ficheiro não começa por %PDF-.');
  const bruto = buf.toString('latin1');
  const textos = [bruto];
  // Fluxos FlateDecode (inclui fluxos de objetos /ObjStm, onde os campos ficam nos PDF modernos).
  const reFluxo = /<<((?:(?!>>\s*stream)[\s\S]){0,2000}?)>>\s*stream\r?\n/g;
  let m; let descomprimido = 0;
  while ((m = reFluxo.exec(bruto)) !== null) {
    const dic = m[1];
    if (!/\/FlateDecode/.test(dic) || /\/(?:Image|XObject|FontFile|DCTDecode)/.test(dic)) continue;
    const ini = m.index + m[0].length;
    const lenM = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dic);
    const fim = lenM ? ini + Number(lenM[1]) : bruto.indexOf('endstream', ini);
    if (fim <= ini || fim > buf.length) continue;
    try {
      const t = zlib.inflateSync(buf.subarray(ini, fim), { maxOutputLength: MAX_DESCOMPRIMIDO }).toString('latin1');
      descomprimido += t.length;
      if (descomprimido > MAX_DESCOMPRIMIDO) break;
      if (/\/T\s*[(<]/.test(t)) textos.push(t);
    } catch { /* fluxo danificado ou com outro filtro: ignora */ }
  }
  const pares = [];
  for (const s of textos) {
    const reT = /\/T\s*(?=[(<])/g;
    let t;
    while ((t = reT.exec(s)) !== null && pares.length < 500) { // uma ficha tem dezenas de campos, não milhares
      const [nome, depois] = lerValorPdf(s, t.index + t[0].length);
      if (nome === null) continue;
      // Procura /V no mesmo dicionário (até ao fim do objeto, numa janela curta).
      const janela = s.slice(Math.max(0, t.index - 1500), Math.min(s.length, depois + 1500));
      const rel = t.index - Math.max(0, t.index - 1500);
      const inicioDic = janela.lastIndexOf('<<', rel);
      const fimDic = janela.indexOf('>>', rel);
      const dic = janela.slice(inicioDic < 0 ? 0 : inicioDic, fimDic < 0 ? janela.length : fimDic);
      const v = /\/V\s*(?=[(</])/.exec(dic);
      if (!v) continue;
      const [valor] = lerValorPdf(dic, v.index + v[0].length);
      if (valor !== null && valor !== 'Off') pares.push([nome, valor]);
    }
  }
  return pares;
}

// ---------- TXT, CSV ----------
function decodificarTexto(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
  const u = buf.toString('utf8');
  return u.includes('�') ? buf.toString('latin1') : u; // ficheiros antigos do Windows em Latin-1
}

function lerTexto(texto) {
  const linhas = texto.split(/\r?\n/);
  const pares = paresDeLinhas(linhas);
  for (const l of linhas) {
    if (/^\s*[^:]{1,60}:/.test(l)) continue;
    const sep = l.includes('\t') ? '\t' : l.includes(';') ? ';' : ',';
    const cel = l.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, '$1').replace(/""/g, '"'));
    if (cel.length >= 2 && cel[0]) pares.push([cel[0], cel.slice(1).filter(Boolean).join(' ')]);
  }
  return pares;
}

// ---------- EML ----------
function decodificarParte(cabecalhos, corpo) {
  const cte = (/content-transfer-encoding:\s*([^\s;]+)/i.exec(cabecalhos) || [])[1]?.toLowerCase();
  const charset = ((/charset="?([^";\s]+)/i.exec(cabecalhos) || [])[1] || 'utf-8').toLowerCase();
  let b;
  if (cte === 'base64') b = Buffer.from(corpo.replace(/\s+/g, ''), 'base64');
  else if (cte === 'quoted-printable') {
    const s = corpo.replace(/=\r?\n/g, '');
    const bytes = [];
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '=' && /^[0-9a-f]{2}$/i.test(s.slice(i + 1, i + 3))) { bytes.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; } else bytes.push(s.charCodeAt(i) & 0xff);
    }
    b = Buffer.from(bytes);
  } else b = Buffer.from(corpo, 'latin1');
  return /iso-8859|latin1|windows-1252/.test(charset) ? b.toString('latin1') : b.toString('utf8');
}

function textoEml(bruto, profundidade = 0) {
  const sepI = bruto.search(/\r?\n\r?\n/);
  const cab = sepI < 0 ? bruto : bruto.slice(0, sepI).replace(/\r?\n[ \t]+/g, ' ');
  const corpo = sepI < 0 ? '' : bruto.slice(sepI).replace(/^\r?\n\r?\n/, '');
  const fronteira = (/content-type:\s*multipart\/[^\n]*?boundary="?([^";\r\n]+)"?/i.exec(cab) || [])[1];
  if (fronteira && profundidade < 5) {
    const partes = corpo.split('--' + fronteira).slice(1, -1);
    let html = '';
    for (const p of partes) {
      const t = textoEml(p.replace(/^\r?\n/, ''), profundidade + 1);
      if (t.tipo === 'text/plain' && t.texto) return { tipo: 'text/plain', texto: t.texto };
      if (t.texto && !html) html = t.texto;
    }
    return { tipo: 'text/plain', texto: html };
  }
  const tipo = ((/content-type:\s*([^;\s]+)/i.exec(cab) || [])[1] || 'text/plain').toLowerCase();
  if (!tipo.startsWith('text/')) return { tipo, texto: '' };
  let texto = decodificarParte(cab, corpo);
  if (tipo === 'text/html') texto = decodificarEntidades(texto.replace(/<(br|\/p|\/tr|\/div)[^>]*>/gi, '\n').replace(/<\/t[dh]>/gi, ': ').replace(/<[^>]+>/g, ''));
  return { tipo, texto };
}

function lerEml(buf) {
  return lerTexto(textoEml(buf.toString('latin1')).texto.replace(/:\s*:/g, ':'));
}

// ---------- MSG (OLE / Compound File Binary) ----------
function lerMsg(buf) {
  if (buf.length < 512 || buf.readUInt32LE(0) !== 0xe011cfd0 || buf.readUInt32LE(4) !== 0xe11ab1a1) throw new Error('O ficheiro MSG não é um ficheiro composto OLE.');
  const tamSetor = 1 << buf.readUInt16LE(30);
  const tamMini = 1 << buf.readUInt16LE(32);
  const nFat = buf.readUInt32LE(44);
  const dirIni = buf.readUInt32LE(48);
  const corteMini = buf.readUInt32LE(56);
  const miniFatIni = buf.readUInt32LE(60);
  let difat = buf.readUInt32LE(68);
  const setor = (n) => 512 + n * tamSetor;
  const fatSetores = [];
  for (let i = 0; i < 109 && fatSetores.length < nFat; i++) fatSetores.push(buf.readUInt32LE(76 + i * 4));
  for (let guarda = 0; difat < 0xfffffffa && fatSetores.length < nFat && guarda < 10000; guarda++) {
    const off = setor(difat);
    for (let i = 0; i < tamSetor / 4 - 1 && fatSetores.length < nFat; i++) fatSetores.push(buf.readUInt32LE(off + i * 4));
    difat = buf.readUInt32LE(off + tamSetor - 4);
  }
  const fat = [];
  for (const s of fatSetores) { const off = setor(s); for (let i = 0; i < tamSetor / 4 && off + i * 4 + 4 <= buf.length; i++) fat.push(buf.readUInt32LE(off + i * 4)); }
  const cadeia = (ini, tabela) => { const r = []; for (let s = ini, g = 0; s < 0xfffffffa && g < tabela.length + 1; s = tabela[s], g++) r.push(s); return r; };
  const lerCadeia = (ini) => Buffer.concat(cadeia(ini, fat).map((s) => buf.subarray(setor(s), setor(s) + tamSetor)));
  const dir = lerCadeia(dirIni);
  const entradas = [];
  for (let off = 0; off + 128 <= dir.length; off += 128) {
    const nLen = dir.readUInt16LE(off + 64);
    entradas.push({ nome: dir.toString('utf16le', off, off + Math.max(0, nLen - 2)), tipo: dir[off + 66], ini: dir.readUInt32LE(off + 116), tam: dir.readUInt32LE(off + 120) });
  }
  const raiz = entradas[0];
  const miniFat = []; if (miniFatIni < 0xfffffffa) { const b = lerCadeia(miniFatIni); for (let i = 0; i + 4 <= b.length; i += 4) miniFat.push(b.readUInt32LE(i)); }
  const miniStream = raiz && raiz.ini < 0xfffffffa ? lerCadeia(raiz.ini) : Buffer.alloc(0);
  const conteudo = (e) => {
    if (e.tam < corteMini) return Buffer.concat(cadeia(e.ini, miniFat).map((s) => miniStream.subarray(s * tamMini, (s + 1) * tamMini))).subarray(0, e.tam);
    return lerCadeia(e.ini).subarray(0, e.tam);
  };
  // Corpo de texto: propriedade PR_BODY (0x1000) em Unicode (001F) ou ANSI (001E), só no armazenamento de topo.
  const unicode = entradas.find((e) => e.tipo === 2 && e.nome === '__substg1.0_1000001F');
  const ansi = entradas.find((e) => e.tipo === 2 && e.nome === '__substg1.0_1000001E');
  const assunto = entradas.find((e) => e.tipo === 2 && e.nome === '__substg1.0_0037001F');
  let texto = '';
  if (unicode) texto = conteudo(unicode).toString('utf16le');
  else if (ansi) texto = conteudo(ansi).toString('latin1');
  const pares = lerTexto(texto.replace(/\0+$/, ''));
  return { pares, assunto: assunto ? conteudo(assunto).toString('utf16le').replace(/\0+$/, '') : undefined };
}

// ---------- entrada ----------
function lerFicha(buf, nome) {
  const ext = extensao(nome);
  const resultado = {
    nome: String(nome || '').slice(0, 255), formato: ext, tamanho: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'), lido: false, campos: {}, outros: {}, avisos: [],
  };
  if (!ADMITIDOS.includes(ext)) { const e = new Error(`Tipo de ficheiro não admitido (.${ext || '?'}).`); e.status = 415; throw e; }
  if (buf.length > MAX_FICHEIRO) { const e = new Error('O ficheiro excede 20 MB.'); e.status = 413; throw e; }
  if (!LIDOS.includes(ext)) {
    resultado.avisos.push('Este tipo de ficheiro não é lido automaticamente: o gestor lê o pedido e regista os dados.');
    return resultado;
  }
  let pares = [];
  try {
    if (ext === 'docx') pares = lerDocx(buf);
    else if (ext === 'odt') pares = lerOdt(buf);
    else if (ext === 'xlsx') pares = lerXlsx(buf);
    else if (ext === 'pdf') pares = lerPdf(buf);
    else if (ext === 'txt' || ext === 'csv') pares = lerTexto(decodificarTexto(buf));
    else if (ext === 'eml') pares = lerEml(buf);
    else if (ext === 'msg') { const r = lerMsg(buf); pares = r.pares; if (r.assunto) resultado.assunto = r.assunto; }
  } catch (e) {
    resultado.avisos.push(`Não foi possível ler o ficheiro: ${e.message}`);
    return resultado;
  }
  const { campos, outros } = mapear(pares);
  resultado.campos = campos;
  resultado.outros = outros;
  resultado.lido = Object.keys(campos).length > 0;
  if (!resultado.lido) resultado.avisos.push(ext === 'pdf'
    ? 'Não foram encontrados campos de formulário: o PDF pode ser digitalizado ou não preenchível. O gestor lê o pedido.'
    : 'Não foram encontrados campos da ficha de pedido. O gestor lê o pedido.');
  const obrigatorios = ['cliente', 'data', 'recursos'];
  const faltam = obrigatorios.filter((c) => !campos[c]);
  if (resultado.lido && faltam.length) resultado.avisos.push(`Campos em falta: ${faltam.join(', ')}.`);
  if (campos.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(campos.email)) resultado.avisos.push('O e-mail lido não parece válido.');
  if (campos.nif && !nifValido(campos.nif)) resultado.avisos.push('O NIF lido não passa no dígito de controlo.');
  return resultado;
}

// NIF português: 9 dígitos, dígito de controlo módulo 11.
function nifValido(nif) {
  const d = String(nif).replace(/\D/g, '');
  if (d.length !== 9) return false;
  let soma = 0;
  for (let i = 0; i < 8; i++) soma += Number(d[i]) * (9 - i);
  const resto = soma % 11;
  return Number(d[8]) === (resto < 2 ? 0 : 11 - resto);
}

module.exports = { lerFicha, nifValido, MAX_FICHEIRO, ADMITIDOS, LIDOS };
