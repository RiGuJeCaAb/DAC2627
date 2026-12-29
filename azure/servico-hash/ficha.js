'use strict';
// DACEventReq · leitura da «Ficha de pedido GesEventos» (sem dependências externas).
// O cliente não escreve dados na app: junta a ficha preenchida e este módulo lê os campos.
//   Formatos lidos: XLSX, ODS (tabela Campo | Valor), DOCX, ODT (tabela de duas colunas ou linhas «Campo: valor»),
//   PDF preenchível (campos de formulário com os nomes canónicos), CSV, TXT, EML e MSG do Outlook («Campo: valor» ou «campo;valor»).
//   Sem leitura automática: imagens, PDF digitalizados, DOC, RTF, PPTX e ODP. Ficam para o gestor ler.
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { lerZip, ErroZip } = require('./zip');

const MAX_BYTES = 20 * 1000 * 1000; // 20 MB decimais, como o controlo de anexos do Power Apps.
const MAX_PDF_INFLADO = 60 * 1000 * 1000;

const OBRIGATORIOS = ['tipo_pedido', 'recurso', 'data', 'hora_inicio', 'hora_fim'];

// Rótulo normalizado (minúsculas, sem acentos, sem pontuação) → campo canónico.
const ROTULOS = {
  tipo_pedido: ['tipo', 'tipo de pedido', 'tipo pedido', 'pedido'],
  recurso: ['recurso', 'recursos', 'recurso pretendido', 'sala', 'sala pretendida', 'equipamento', 'equipamento pretendido', 'sala ou equipamento'],
  data: ['data', 'dia', 'data pretendida', 'data do evento'],
  hora_inicio: ['inicio', 'hora de inicio', 'hora inicio', 'das'],
  hora_fim: ['fim', 'hora de fim', 'hora fim', 'ate', 'termino', 'hora de termino'],
  horario: ['horario', 'hora', 'horas'],
  pessoas: ['pessoas', 'n de pessoas', 'n pessoas', 'numero de pessoas', 'participantes', 'n de participantes', 'numero de participantes', 'lugares'],
  equipamento_extra: ['equipamento extra', 'extras', 'material extra', 'equipamento adicional', 'necessidades'],
  observacoes: ['observacoes', 'notas', 'obs', 'notas para o gestor'],
  contacto: ['contacto', 'contacto no dia', 'pessoa de contacto', 'responsavel', 'telefone']
};
const MAPA = new Map();
for (const [campo, lista] of Object.entries(ROTULOS)) for (const r of lista) MAPA.set(r, campo);

const SEM_LEITURA = new Set(['jpg', 'jpeg', 'png', 'gif', 'tif', 'tiff', 'heic', 'heif', 'webp', 'jxl', 'bmp', 'doc', 'rtf', 'pptx', 'odp', 'xls']);

class ErroFicha extends Error {
  constructor(mensagem, status = 422) { super(mensagem); this.status = status; }
}

function normalizar(rotulo) {
  return String(rotulo || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[º°ª]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
}

function campoDoRotulo(rotulo) {
  return MAPA.get(normalizar(rotulo)) || null;
}

const ENTIDADES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function desescapar(xml) {
  return xml.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTIDADES[e] ?? m;
  });
}

const limpar = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();

// ---------- extração de pares rótulo/valor por formato ----------

function textoWord(xml) {
  let t = '';
  for (const m of xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(tab|br|cr)\/>|<\/w:p>/g)) t += m[1] !== undefined ? desescapar(m[1]) : m[2] ? ' ' : '\n';
  return t;
}

// Junta os «Rótulo: valor» escritos fora da tabela, só para os campos que a tabela não tem. Na ficha oficial as dicas
// de «Como preencher» têm a mesma forma («Pessoas: Número inteiro…») e não são respostas.
const DICAS = new Set(['Número inteiro de pessoas previstas.', 'Projetor, microfones, mesas… o que precisares além do recurso.', 'Tudo o que a equipa deva saber.', 'Telefone ou e-mail para a equipa falar contigo.'].map(normalizar));
function juntarSoltos(pares, soltos) {
  const naTabela = new Set(pares.map(([r]) => campoDoRotulo(r)));
  return pares.concat(soltos.filter(([r, v]) => !naTabela.has(campoDoRotulo(r)) && !DICAS.has(normalizar(v))));
}

function paresDocx(arq) {
  const doc = arq.get('word/document.xml');
  if (!doc) throw new ErroFicha('O DOCX não tem word/document.xml.');
  const xml = doc.toString('utf8');
  const pares = [];
  // 1) controlos de conteúdo com etiqueta (w:tag) igual ao nome do campo
  for (const m of xml.matchAll(/<w:sdt>([\s\S]*?)<\/w:sdt>/g)) {
    const tag = /<w:tag w:val="([^"]*)"/.exec(m[1]);
    const conteudo = /<w:sdtContent>([\s\S]*)<\/w:sdtContent>/.exec(m[1]);
    if (tag && conteudo) pares.push([desescapar(tag[1]), textoWord(conteudo[1])]);
  }
  // 2) linhas de tabela: primeira célula = rótulo, segunda = valor
  for (const linha of xml.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)) {
    const celulas = [...linha[0].matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)].map((c) => limpar(textoWord(c[1])));
    if (celulas.length >= 2) pares.push([celulas[0], celulas[1]]);
  }
  // 3) parágrafos fora das tabelas com «Rótulo: valor»
  const semTabelas = xml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, '');
  const soltos = [];
  for (const p of semTabelas.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) soltos.push(...paresDeLinhas(textoWord(p[0])));
  return juntarSoltos(pares, soltos);
}

function textoOdf(xml) {
  return desescapar(xml
    .replace(/<text:s(?:\s+text:c="(\d+)")?\s*\/>/g, (m, n) => ' '.repeat(Number(n || 1)))
    .replace(/<text:(tab|line-break)\s*\/>|<\/text:(?:p|h)>/g, ' ')
    .replace(/<[^>]+>/g, ''));
}

function celulaOds(atributos, interior) {
  const tipo = /office:value-type="([^"]+)"/.exec(atributos)?.[1];
  if (tipo === 'date') {
    const v = /office:date-value="(\d{4})-(\d{2})-(\d{2})/.exec(atributos);
    if (v) return `${v[3]}/${v[2]}/${v[1]}`;
  }
  if (tipo === 'time') {
    const v = /office:time-value="PT(\d+)H(\d+)M/.exec(atributos);
    if (v) return `${v[1].padStart(2, '0')}:${v[2].padStart(2, '0')}`;
  }
  return limpar(textoOdf(interior));
}

function paresOdf(arq, folha) {
  const c = arq.get('content.xml');
  if (!c) throw new ErroFicha('O ficheiro OpenDocument não tem content.xml.');
  const tudo = c.toString('utf8');
  const xml = folha ? (/<table:table[ >][\s\S]*?<\/table:table>/.exec(tudo)?.[0] ?? '') : tudo; // no ODS só conta a primeira folha
  const pares = [];
  for (const linha of xml.matchAll(/<table:table-row[ >][\s\S]*?<\/table:table-row>/g)) {
    const celulas = [];
    for (const m of linha[0].matchAll(/<table:table-cell([^>]*?)(?:\/>|>([\s\S]*?)<\/table:table-cell>)/g)) {
      celulas.push(celulaOds(m[1], m[2] || ''));
    }
    const cheias = celulas.filter(Boolean);
    if (cheias.length >= 2) pares.push([cheias[0], cheias[1]]);
    else if (cheias.length === 1 && celulas.length >= 2) pares.push([cheias[0], '']); // campo da tabela por preencher
  }
  if (folha) return pares;
  const semTabelas = xml.replace(/<table:table[ >][\s\S]*?<\/table:table>/g, '');
  const soltos = [];
  for (const p of semTabelas.matchAll(/<text:(p|h)[ >][\s\S]*?<\/text:\1>/g)) soltos.push(...paresDeLinhas(textoOdf(p[0])));
  return juntarSoltos(pares, soltos);
}

function colunaDe(ref) {
  const letras = /^[A-Z]+/.exec(ref)?.[0] || 'A';
  return [...letras].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0);
}

function paresXlsx(arq) {
  const wb = arq.get('xl/workbook.xml')?.toString('utf8');
  if (!wb) throw new ErroFicha('O XLSX não tem xl/workbook.xml.');
  const rid = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(wb)?.[1];
  const rels = arq.get('xl/_rels/workbook.xml.rels')?.toString('utf8') || '';
  let alvo = 'worksheets/sheet1.xml';
  if (rid) {
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      if (m[0].includes(`Id="${rid}"`)) alvo = /Target="([^"]+)"/.exec(m[0])?.[1] || alvo;
    }
  }
  const caminho = alvo.startsWith('/') ? alvo.slice(1) : `xl/${alvo}`.replace(/\/\.\//g, '/');
  const folha = arq.get(caminho)?.toString('utf8');
  if (!folha) throw new ErroFicha('Não foi possível encontrar a primeira folha do XLSX.');
  const partilhadas = [];
  const ss = arq.get('xl/sharedStrings.xml')?.toString('utf8') || '';
  for (const si of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    partilhadas.push(desescapar([...si[1].replace(/<rPh[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((t) => t[1]).join('')));
  }
  const pares = [];
  for (const linha of folha.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const celulas = [];
    for (const c of linha[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const at = c[1];
      const int = c[2] || '';
      const tipo = /\bt="([^"]+)"/.exec(at)?.[1];
      const ref = /\br="([A-Z]+\d+)"/.exec(at)?.[1];
      let valor;
      if (tipo === 's') valor = partilhadas[Number(/<v>([^<]*)<\/v>/.exec(int)?.[1])];
      else if (tipo === 'inlineStr') valor = desescapar([...int.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((t) => t[1]).join(''));
      else {
        const v = /<v>([^<]*)<\/v>/.exec(int)?.[1];
        valor = v === undefined ? '' : (tipo === 'str' || tipo === 'b' || tipo === 'e' ? desescapar(v) : { numero: Number(v) });
      }
      if (valor !== '' && valor !== undefined) celulas.push({ col: ref ? colunaDe(ref) : celulas.length + 1, valor });
    }
    celulas.sort((a, b) => a.col - b.col);
    if (celulas.length >= 2 && typeof celulas[0].valor === 'string') pares.push([celulas[0].valor, celulas[1].valor]);
  }
  return pares;
}

// ---------- PDF preenchível ----------

function textoPdfLiteral(bruto) {
  const bytes = [];
  for (let i = 0; i < bruto.length; i++) {
    let ch = bruto.charCodeAt(i);
    if (ch === 0x5c) {
      const s = bruto[++i];
      const esc = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
      if (s in esc) ch = esc[s];
      else if (/[0-7]/.test(s)) {
        let oct = s;
        while (oct.length < 3 && /[0-7]/.test(bruto[i + 1])) oct += bruto[++i];
        ch = parseInt(oct, 8) & 0xff;
      } else if (s === '\r' || s === '\n') { if (s === '\r' && bruto[i + 1] === '\n') i++; continue; }
      else ch = s.charCodeAt(0);
    }
    bytes.push(ch & 0xff);
  }
  return descodificarBytesPdf(Buffer.from(bytes));
}

function descodificarBytesPdf(buf) {
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const le = Buffer.from(buf.subarray(2));
    for (let i = 0; i + 1 < le.length; i += 2) { const t = le[i]; le[i] = le[i + 1]; le[i + 1] = t; }
    return le.toString('utf16le');
  }
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
  return buf.toString('latin1');
}

// Posição do «)» que fecha a string que começa em i, sem a descodificar.
function fimStringPdf(txt, i) {
  let nivel = 0;
  for (let j = i; j < txt.length; j++) {
    const c = txt[j];
    if (c === '\\') { j++; continue; }
    if (c === '(') nivel++;
    else if (c === ')' && --nivel === 0) return j;
  }
  return txt.length;
}

function lerStringPdf(txt, i) {
  // devolve [valor, fim] para uma string literal (…) ou hexadecimal <…> que começa em i
  if (txt[i] === '(') {
    const j = fimStringPdf(txt, i);
    return [textoPdfLiteral(txt.slice(i + 1, Math.min(j, i + 20001))), j + 1];
  }
  if (txt[i] === '<' && txt[i + 1] !== '<') {
    const j = txt.indexOf('>', i);
    if (j < 0) return [null, txt.length];
    const hex = txt.slice(i + 1, j).replace(/\s+/g, '');
    return [descodificarBytesPdf(Buffer.from(hex.length % 2 ? hex + '0' : hex, 'hex')), j + 1];
  }
  return [null, i + 1];
}

// Troca o conteúdo dos fluxos por espaços, sem mudar as posições: um «(» solto no meio do desenho da página fazia saltar
// os objetos seguintes, e é no fim do ficheiro que os leitores que gravam por acrescento põem os valores.
const cabecalhoFluxo = (txt, i) => { const antes = txt.slice(Math.max(0, i - 400), i); return antes.slice(antes.lastIndexOf('obj') + 3); };
function semFluxosPdf(txt) {
  const re = /(?<!end)stream\r?\n/g;
  let saida = '';
  let desde = 0;
  let m;
  while ((m = re.exec(txt))) {
    const ini = m.index + m[0].length;
    const fim = txt.indexOf('endstream', ini);
    if (fim < 0) break;
    const cab = cabecalhoFluxo(txt, m.index);
    if (!/\/ObjStm\b/.test(cab) || /\/Filter\b/.test(cab)) { saida += txt.slice(desde, ini) + ' '.repeat(fim - ini); desde = fim; }
    re.lastIndex = fim + 9;
  }
  return saida + txt.slice(desde);
}

// Percorre o texto e devolve os dicionários «<< … >>» (incluindo os interiores), com a posição, saltando as strings.
function dicionariosPdf(txt) {
  const pilha = [];
  const dicts = [];
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (c === '(') { i = fimStringPdf(txt, i); continue; }
    if (c === '%' && !pilha.length) { const fim = txt.indexOf('\n', i); i = fim < 0 ? txt.length : fim; continue; }
    if (c === '<' && txt[i + 1] === '<') { pilha.push(i); i++; continue; }
    if (c === '<') { const fim = txt.indexOf('>', i); if (fim > 0) i = fim; continue; }
    if (c === '>' && txt[i + 1] === '>' && pilha.length) { const ini = pilha.pop(); dicts.push({ pos: ini, d: txt.slice(ini, i + 2) }); i++; }
  }
  return dicts;
}

// Lê o valor de uma chave ao nível de topo do dicionário (não dentro de dicionários interiores).
function chavePdf(dict, chave) {
  let nivel = 0;
  for (let i = 0; i < dict.length; i++) {
    const c = dict[i];
    if (c === '(') { i = fimStringPdf(dict, i); continue; }
    if (c === '<' && dict[i + 1] === '<') { nivel++; i++; continue; }
    if (c === '>' && dict[i + 1] === '>') { nivel--; i++; continue; }
    if (c === '<') { const fim = dict.indexOf('>', i); if (fim > 0) i = fim; continue; }
    if (nivel === 1 && c === '/' && dict.startsWith(chave, i + 1) && !/[A-Za-z0-9]/.test(dict[i + 1 + chave.length] || '')) {
      let j = i + 1 + chave.length;
      while (/\s/.test(dict[j])) j++;
      if (dict[j] === '(' || (dict[j] === '<' && dict[j + 1] !== '<')) return lerStringPdf(dict, j)[0];
      if (dict[j] === '/') return /^\/([^\s/<>[\]()]+)/.exec(dict.slice(j))?.[1].replace(/#([0-9A-Fa-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))) || null;
      return null;
    }
  }
  return null;
}

function paresPdf(buf) {
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new ErroFicha('O ficheiro não é um PDF válido.');
  const bruto = buf.toString('latin1');
  if (/\/Encrypt\b/.test(bruto)) throw new ErroFicha('O PDF está protegido. Guarda a ficha sem palavra-passe e carrega-a de novo.');
  const semFluxos = semFluxosPdf(bruto);
  const dicts = dicionariosPdf(semFluxos);
  const gravacoes = [...semFluxos.matchAll(/%%EOF/g)].map((x) => x.index);
  let inflado = 0;
  const re = /\/FlateDecode[\s\S]{0,400}?stream\r?\n/g;
  let m;
  while ((m = re.exec(bruto))) {
    const ini = m.index + m[0].length;
    const fim = bruto.indexOf('endstream', ini);
    if (fim < 0) break;
    const resta = MAX_PDF_INFLADO - inflado;
    if (resta <= 0) throw new ErroFicha('O PDF descomprimido passa o limite.');
    try {
      const out = zlib.inflateSync(buf.subarray(ini, fim), { maxOutputLength: resta, finishFlush: zlib.constants.Z_SYNC_FLUSH });
      inflado += out.length;
      for (const { d } of dicionariosPdf(out.toString('latin1'))) dicts.push({ pos: ini, d });
    } catch (e) {
      if (e && e.code === 'ERR_BUFFER_TOO_LARGE') throw new ErroFicha('O PDF descomprimido passa o limite.');
    }
    re.lastIndex = fim;
  }
  // O mesmo campo pode estar mais de uma vez, quando o PDF foi gravado por acrescento: vale a versão mais perto do fim.
  const pares = [];
  const vistos = new Map(); // nome → gravação mais recente em que aparece
  let g = gravacoes.length;
  for (const { pos, d } of dicts.filter((x) => x.d.includes('/T')).sort((a, b) => b.pos - a.pos)) {
    while (g > 0 && gravacoes[g - 1] > pos) g--;
    const nome = chavePdf(d, 'T');
    if (!nome || (vistos.has(nome) && vistos.get(nome) !== g)) continue;
    vistos.set(nome, g);
    const valor = chavePdf(d, 'V');
    if (valor !== null && valor !== 'Off') pares.push([nome, valor]);
  }
  return pares;
}

// ---------- texto simples, CSV e e-mail ----------

function textoDe(buf) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  const utf8 = buf.toString('utf8');
  return utf8.includes('�') ? buf.toString('latin1') : utf8;
}

function paresDeLinhas(texto) {
  const pares = [];
  for (const linha of String(texto).split(/\r?\n/)) {
    const m = /^([^:;\t]{1,40}?)\s*[:;\t]\s*(.*)$/.exec(linha.trim());
    if (m && m[2].trim()) pares.push([m[1].replace(/^"|"$/g, ''), m[2].trim().replace(/^"(.*)"$/, '$1')]);
  }
  return pares;
}

function descodificarParte(cabecalhos, corpo) {
  const cte = /content-transfer-encoding:\s*([\w-]+)/i.exec(cabecalhos)?.[1]?.toLowerCase();
  const charset = /charset="?([\w-]+)"?/i.exec(cabecalhos)?.[1]?.toLowerCase() || 'utf-8';
  let bytes;
  if (cte === 'base64') bytes = Buffer.from(corpo.replace(/\s+/g, ''), 'base64');
  else if (cte === 'quoted-printable') {
    const s = corpo.replace(/=\r?\n/g, '');
    const arr = [];
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) { arr.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; } else arr.push(s.charCodeAt(i) & 0xff);
    }
    bytes = Buffer.from(arr);
  } else bytes = Buffer.from(corpo, 'latin1');
  return /^(utf-?8)$/.test(charset) ? bytes.toString('utf8') : bytes.toString('latin1');
}

function textoEml(buf) {
  const txt = buf.toString('latin1');
  const sep = txt.search(/\r?\n\r?\n/);
  if (sep < 0) return '';
  const cab = txt.slice(0, sep).replace(/\r?\n[ \t]+/g, ' ');
  const corpo = txt.slice(sep).replace(/^\r?\n\r?\n/, '');
  const fronteira = /boundary="?([^";\r\n]+)"?/i.exec(cab)?.[1];
  if (!fronteira) return descodificarParte(cab, corpo);
  for (const parte of corpo.split('--' + fronteira)) {
    const s = parte.search(/\r?\n\r?\n/);
    if (s < 0) continue;
    const pc = parte.slice(0, s).replace(/\r?\n[ \t]+/g, ' ');
    if (/content-type:\s*text\/plain/i.test(pc) && !/content-disposition:\s*attachment/i.test(pc)) return descodificarParte(pc, parte.slice(s).replace(/^\r?\n\r?\n/, ''));
  }
  return '';
}

// ---------- MSG (OLE / Compound File Binary) ----------
// Leitura mínima e defensiva: só a geometria da norma [MS-CFB] (versão 3 com setores de 512 bytes, versão 4 com 4096),
// cadeias de setores sem repetições e sem setores fora do ficheiro, para um MSG malicioso não esgotar a memória.
const FIM_CADEIA = 0xfffffffa;
function textoMsg(buf) {
  const mau = (m = 'O ficheiro MSG está danificado.') => new ErroFicha(m);
  if (buf.length < 512 || buf.readUInt32LE(0) !== 0xe011cfd0 || buf.readUInt32LE(4) !== 0xe11ab1a1) throw mau('O ficheiro MSG não é um ficheiro composto OLE.');
  const versao = buf.readUInt16LE(26);
  const deslocSetor = buf.readUInt16LE(30);
  if (!((versao === 3 && deslocSetor === 9) || (versao === 4 && deslocSetor === 12)) || buf.readUInt16LE(32) !== 6) throw mau();
  const tamSetor = 1 << deslocSetor;
  const tamMini = 64;
  const totalSetores = Math.floor(buf.length / tamSetor) - 1; // o cabeçalho ocupa o primeiro setor
  const nFat = buf.readUInt32LE(44);
  if (nFat === 0 || nFat > totalSetores) throw mau();
  const dirIni = buf.readUInt32LE(48);
  const corteMini = buf.readUInt32LE(56);
  const miniFatIni = buf.readUInt32LE(60);
  const setor = (n) => {
    if (n >= totalSetores) throw mau();
    return (n + 1) * tamSetor;
  };
  // Cadeia de setores a partir de `ini`, recusando ciclos e setores inexistentes.
  const cadeia = (ini, tabela, limite) => {
    const r = [];
    const vistos = new Set();
    for (let s = ini; s < FIM_CADEIA; s = tabela[s]) {
      if (s >= limite || vistos.has(s) || s >= tabela.length) throw mau();
      vistos.add(s); r.push(s);
    }
    return r;
  };
  const fatSetores = [];
  for (let i = 0; i < 109 && fatSetores.length < nFat; i++) fatSetores.push(buf.readUInt32LE(76 + i * 4));
  const difatVistos = new Set();
  for (let difat = buf.readUInt32LE(68); difat < FIM_CADEIA && fatSetores.length < nFat;) {
    if (difatVistos.has(difat)) throw mau();
    difatVistos.add(difat);
    const off = setor(difat);
    for (let i = 0; i < tamSetor / 4 - 1 && fatSetores.length < nFat; i++) fatSetores.push(buf.readUInt32LE(off + i * 4));
    difat = buf.readUInt32LE(off + tamSetor - 4);
  }
  if (new Set(fatSetores).size !== fatSetores.length) throw mau();
  const fat = new Uint32Array(fatSetores.length * (tamSetor / 4));
  fatSetores.forEach((s, k) => { const off = setor(s); for (let i = 0; i < tamSetor / 4; i++) fat[k * (tamSetor / 4) + i] = buf.readUInt32LE(off + i * 4); });
  const lerCadeia = (ini) => Buffer.concat(cadeia(ini, fat, totalSetores).map((s) => buf.subarray(setor(s), setor(s) + tamSetor)));
  const dir = lerCadeia(dirIni);
  const entradas = [];
  for (let off = 0; off + 128 <= dir.length; off += 128) {
    const nLen = Math.min(64, dir.readUInt16LE(off + 64));
    entradas.push({ nome: dir.toString('utf16le', off, off + Math.max(0, nLen - 2)), tipo: dir[off + 66], ini: dir.readUInt32LE(off + 116), tam: dir.readUInt32LE(off + 120) });
  }
  const raiz = entradas[0];
  let miniFat = new Uint32Array(0);
  if (miniFatIni < FIM_CADEIA) { const b = lerCadeia(miniFatIni); miniFat = new Uint32Array(b.length >> 2); for (let i = 0; i < miniFat.length; i++) miniFat[i] = b.readUInt32LE(i * 4); }
  const miniStream = raiz && raiz.ini < FIM_CADEIA ? lerCadeia(raiz.ini) : Buffer.alloc(0);
  const conteudo = (e) => {
    if (e.tam > buf.length) throw mau();
    if (e.tam < corteMini) {
      return Buffer.concat(cadeia(e.ini, miniFat, Math.floor(miniStream.length / tamMini)).map((s) => miniStream.subarray(s * tamMini, (s + 1) * tamMini))).subarray(0, e.tam);
    }
    return lerCadeia(e.ini).subarray(0, e.tam);
  };
  // Corpo de texto: propriedade PR_BODY (0x1000) em Unicode (001F) ou ANSI (001E), só no armazenamento de topo.
  const unicode = entradas.find((e) => e.tipo === 2 && e.nome === '__substg1.0_1000001F');
  const ansi = entradas.find((e) => e.tipo === 2 && e.nome === '__substg1.0_1000001E');
  let texto = '';
  if (unicode) texto = conteudo(unicode).toString('utf16le');
  else if (ansi) texto = conteudo(ansi).toString('latin1');
  return texto.replace(/\0+$/, '');
}

// ---------- normalização e validação ----------

function dataDeSerie(n) {
  const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000);
  return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
}
function horaDeFracao(f) {
  const min = Math.round((f - Math.floor(f)) * 1440) % 1440;
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

function normalizarData(v) {
  if (v && typeof v === 'object') return v.numero > 20000 && v.numero < 80000 ? normalizarData(dataDeSerie(v.numero)) : null;
  const s = limpar(v);
  let d, m, a;
  let r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (r) [, d, m, a] = r;
  else if ((r = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) [, a, m, d] = r;
  else return null;
  const data = new Date(Date.UTC(Number(a), Number(m) - 1, Number(d)));
  if (data.getUTCFullYear() !== Number(a) || data.getUTCMonth() !== Number(m) - 1 || data.getUTCDate() !== Number(d)) return null;
  return `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function normalizarHora(v) {
  if (v && typeof v === 'object') return v.numero >= 0 && v.numero < 1 ? horaDeFracao(v.numero) : null;
  const r = /^(\d{1,2})\s*(?:[:hH.]\s*(\d{2})?)?\s*(?:h|min)?$/.exec(limpar(v));
  if (!r) return null;
  const h = Number(r[1]);
  const mi = Number(r[2] || 0);
  if (h > 23 || mi > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
}

function normalizarTipo(v) {
  const n = normalizar(v);
  const sala = /sala|espaco/.test(n);
  const equipamento = /equip|material/.test(n);
  if (sala && equipamento) return 'Sala e equipamento';
  if (equipamento) return 'Requisição de equipamento';
  if (sala || /reserva/.test(n)) return 'Reserva de sala';
  if (/requisi/.test(n)) return 'Requisição de equipamento';
  return null;
}

const comoTexto = (v) => (v && typeof v === 'object' ? String(v.numero) : limpar(v));

function interpretar(pares) {
  const bruto = {};
  for (const [rotulo, valor] of pares) {
    const campo = campoDoRotulo(rotulo);
    if (!campo || bruto[campo] !== undefined) continue;
    if (valor === null || valor === undefined || (typeof valor === 'string' && !limpar(valor))) continue;
    bruto[campo] = valor;
  }
  const campos = {};
  const avisos = [];
  if (bruto.horario !== undefined && (bruto.hora_inicio === undefined || bruto.hora_fim === undefined)) {
    const partes = comoTexto(bruto.horario).replace(/^das\s+/i, '').split(/\s*(?:[-–—]|(?<!\p{L})(?:até|ate|às|as|a)(?!\p{L}))\s*/iu).filter(Boolean);
    if (partes.length === 2) { bruto.hora_inicio ??= partes[0]; bruto.hora_fim ??= partes[1]; }
  }
  if (bruto.tipo_pedido !== undefined) {
    campos.tipo_pedido = normalizarTipo(comoTexto(bruto.tipo_pedido));
    if (!campos.tipo_pedido) avisos.push(`Tipo de pedido não reconhecido: «${comoTexto(bruto.tipo_pedido)}».`);
  }
  if (bruto.recurso !== undefined) campos.recurso = comoTexto(bruto.recurso);
  if (bruto.data !== undefined) {
    campos.data = normalizarData(bruto.data);
    if (!campos.data) avisos.push(`Data inválida: «${comoTexto(bruto.data)}». Usa DD/MM/AAAA.`);
  }
  for (const h of ['hora_inicio', 'hora_fim']) {
    if (bruto[h] === undefined) continue;
    campos[h] = normalizarHora(bruto[h]);
    if (!campos[h]) avisos.push(`Hora inválida em ${h === 'hora_inicio' ? 'Início' : 'Fim'}: «${comoTexto(bruto[h])}». Usa HH:MM.`);
  }
  if (campos.hora_inicio && campos.hora_fim && campos.hora_fim <= campos.hora_inicio) avisos.push('A hora de fim tem de ser depois da hora de início.');
  if (bruto.pessoas !== undefined) {
    const n = Number(comoTexto(bruto.pessoas).replace(/\D+$/, ''));
    if (Number.isInteger(n) && n > 0 && n < 100000) campos.pessoas = n;
    else avisos.push(`Número de pessoas inválido: «${comoTexto(bruto.pessoas)}».`);
  }
  for (const c of ['equipamento_extra', 'observacoes', 'contacto']) if (bruto[c] !== undefined) campos[c] = comoTexto(bruto[c]).slice(0, 2000);
  for (const k of Object.keys(campos)) if (campos[k] === null) delete campos[k];
  const em_falta = OBRIGATORIOS.filter((c) => bruto[c] === undefined);
  return { campos, em_falta, avisos };
}

function extensao(nome) {
  return (/\.([A-Za-z0-9]+)$/.exec(String(nome || ''))?.[1] || '').toLowerCase();
}

// Ponto de entrada: nome do ficheiro e conteúdo (Buffer). Lança ErroFicha com o estado HTTP adequado.
function lerFicha(nome, buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw new ErroFicha('O ficheiro está vazio.', 400);
  if (buf.length > MAX_BYTES) throw new ErroFicha('O ficheiro passa os 20 MB.', 413);
  const ext = extensao(nome);
  if (SEM_LEITURA.has(ext)) throw new ErroFicha(`O formato .${ext} não tem leitura automática. O gestor lê o pedido.`, 415);
  let pares;
  try {
    if (ext === 'docx') pares = paresDocx(lerZip(buf, (n) => n === 'word/document.xml'));
    else if (ext === 'xlsx' || ext === 'xlsm') pares = paresXlsx(lerZip(buf, (n) => n.startsWith('xl/') && n.endsWith('.xml') || n.endsWith('.rels')));
    else if (ext === 'odt' || ext === 'ods') pares = paresOdf(lerZip(buf, (n) => n === 'content.xml'), ext === 'ods');
    else if (ext === 'pdf') pares = paresPdf(buf);
    else if (ext === 'eml') pares = paresDeLinhas(textoEml(buf));
    else if (ext === 'msg') pares = paresDeLinhas(textoMsg(buf));
    else if (ext === 'txt' || ext === 'csv') pares = paresDeLinhas(textoDe(buf));
    else throw new ErroFicha(ext ? `O formato .${ext} não é aceite.` : 'O ficheiro não tem extensão.', 415);
  } catch (e) {
    if (e instanceof ErroZip) throw new ErroFicha(e.message);
    if (e instanceof RangeError) throw new ErroFicha('O ficheiro está danificado ou incompleto.');
    throw e;
  }
  const r = interpretar(pares);
  return {
    lido: r.em_falta.length === 0 && r.avisos.length === 0,
    formato: ext,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    tamanho: buf.length,
    ...r
  };
}

module.exports = { lerFicha, interpretar, normalizar, campoDoRotulo, ErroFicha, OBRIGATORIOS, ROTULOS, MAX_BYTES };
