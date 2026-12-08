'use strict';
// Leitura e escrita mínimas de ficheiros ZIP (DOCX, XLSX, ODT e ODS são ZIP), só com o módulo zlib do Node.
// Leitura: lê o diretório central, aceita entradas guardadas (0) e comprimidas com deflate (8),
// recusa entradas cifradas e ZIP64 e limita o total descomprimido (defesa contra bombas ZIP).
// Escrita: usada por gerar_fichas.js e pelos testes para produzir fichas modelo.
const zlib = require('node:zlib');

const MAX_DESCOMPRIMIDO = 60 * 1000 * 1000;

const TABELA_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = TABELA_CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

class ErroZip extends Error {}

function fimDoDiretorio(buf) {
  const inicio = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= inicio; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new ErroZip('O ficheiro não é um ZIP válido.');
}

// Devolve um Map nome → Buffer só com as entradas pedidas (ou todas, se 'querer' for omitido).
function lerZip(buf, querer, maxTotal = MAX_DESCOMPRIMIDO) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new ErroZip('O ficheiro não é um ZIP válido.');
  const fim = fimDoDiretorio(buf);
  const total = buf.readUInt16LE(fim + 10);
  let p = buf.readUInt32LE(fim + 16);
  if (p === 0xffffffff || total === 0xffff) throw new ErroZip('ZIP64 não é suportado.');
  const saida = new Map();
  let usado = 0;
  for (let i = 0; i < total; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new ErroZip('Diretório central do ZIP danificado.');
    const flags = buf.readUInt16LE(p + 8);
    const metodo = buf.readUInt16LE(p + 10);
    const comprimido = buf.readUInt32LE(p + 20);
    const descomprimido = buf.readUInt32LE(p + 24);
    const nLen = buf.readUInt16LE(p + 28);
    const eLen = buf.readUInt16LE(p + 30);
    const cLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const nome = buf.toString('utf8', p + 46, p + 46 + nLen);
    p += 46 + nLen + eLen + cLen;
    if (querer && !querer(nome)) continue;
    if (flags & 1) throw new ErroZip('O ficheiro está protegido por palavra-passe.');
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new ErroZip('Entrada do ZIP danificada.');
    const dados = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (dados + comprimido > buf.length) throw new ErroZip('Entrada do ZIP truncada.');
    const bruto = buf.subarray(dados, dados + comprimido);
    const resta = maxTotal - usado;
    if (descomprimido > resta) throw new ErroZip('O conteúdo descomprimido passa o limite.');
    let conteudo;
    if (metodo === 0) conteudo = Buffer.from(bruto);
    else if (metodo === 8) {
      try {
        conteudo = zlib.inflateRawSync(bruto, { maxOutputLength: Math.max(1, resta) });
      } catch {
        throw new ErroZip('Não foi possível descomprimir o ficheiro, ou passa o limite.');
      }
    } else throw new ErroZip(`Método de compressão ${metodo} não suportado.`);
    usado += conteudo.length;
    saida.set(nome, conteudo);
  }
  return saida;
}

// entradas: [{ nome, dados (Buffer|string), guardar (sem compressão, p. ex. 'mimetype' do ODF) }]
function escreverZip(entradas) {
  const locais = [];
  const centrais = [];
  let deslocamento = 0;
  for (const e of entradas) {
    const nome = Buffer.from(e.nome, 'utf8');
    const dados = Buffer.isBuffer(e.dados) ? e.dados : Buffer.from(e.dados, 'utf8');
    const metodo = e.guardar ? 0 : 8;
    const corpo = metodo === 0 ? dados : zlib.deflateRawSync(dados);
    const crc = crc32(dados);
    const cab = Buffer.alloc(30);
    cab.writeUInt32LE(0x04034b50, 0);
    cab.writeUInt16LE(20, 4);
    cab.writeUInt16LE(0x0800, 6);
    cab.writeUInt16LE(metodo, 8);
    cab.writeUInt16LE(0, 10);
    cab.writeUInt16LE(0x21, 12);
    cab.writeUInt32LE(crc, 14);
    cab.writeUInt32LE(corpo.length, 18);
    cab.writeUInt32LE(dados.length, 22);
    cab.writeUInt16LE(nome.length, 26);
    cab.writeUInt16LE(0, 28);
    locais.push(cab, nome, corpo);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(metodo, 10);
    cen.writeUInt16LE(0, 12);
    cen.writeUInt16LE(0x21, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(corpo.length, 20);
    cen.writeUInt32LE(dados.length, 24);
    cen.writeUInt16LE(nome.length, 28);
    cen.writeUInt32LE(deslocamento, 42);
    centrais.push(cen, nome);
    deslocamento += 30 + nome.length + corpo.length;
  }
  const dir = Buffer.concat(centrais);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0);
  fim.writeUInt16LE(entradas.length, 8);
  fim.writeUInt16LE(entradas.length, 10);
  fim.writeUInt32LE(dir.length, 12);
  fim.writeUInt32LE(deslocamento, 16);
  return Buffer.concat([...locais, dir, fim]);
}

module.exports = { lerZip, escreverZip, crc32, ErroZip, MAX_DESCOMPRIMIDO };
