'use strict';
// Lê cada ficha num fio à parte (worker_threads), com um prazo. Um ficheiro feito para demorar, ou só muito estranho, não
// pode parar o processo que também confirma as palavras-passe: passado o prazo o fio é terminado e a ficha é recusada.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { lerFicha, ErroFicha } = require('./ficha');

// Uma ficha normal lê-se em milissegundos e um PDF de 20 MB em cerca de um segundo num computador atual. O F1 é mais lento.
const PRAZO_MS = 20000;

function lerFichaNoFio(nome, buf, prazoMs = PRAZO_MS) {
  return new Promise((resolve, reject) => {
    // Um ficheiro grande passa para o fio sem cópia, e quem chama deixa de o poder usar. Um pequeno pode partilhar memória com
    // outros dados e por isso copia-se.
    const inteiro = buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength && buf.byteLength > 1000 * 1000;
    const bytes = inteiro ? buf : Uint8Array.from(buf);
    const fio = new Worker(__filename, { workerData: { nome, bytes }, transferList: [bytes.buffer], resourceLimits: { maxOldGenerationSizeMb: 384 } });
    let acabou = false;
    const fim = (f) => { if (acabou) return; acabou = true; clearTimeout(relogio); f(); };
    const relogio = setTimeout(() => {
      fim(() => reject(new ErroFicha('O ficheiro demorou demasiado tempo a ler. O gestor lê o pedido.')));
      fio.terminate();
    }, prazoMs);
    fio.once('message', (m) => fim(() => (m.r ? resolve(m.r) : reject(m.status ? new ErroFicha(m.erro, m.status) : new Error(m.erro)))));
    fio.once('error', (e) => fim(() => reject(e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? new ErroFicha('O ficheiro precisa de demasiada memória para ser lido. O gestor lê o pedido.') : e)));
    fio.once('exit', (codigo) => fim(() => reject(new Error(`o fio de leitura saiu com o código ${codigo}`))));
  });
}

if (!isMainThread && workerData && workerData.bytes) {
  try {
    const { nome, bytes } = workerData;
    parentPort.postMessage({ r: lerFicha(nome, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)) });
  } catch (e) {
    parentPort.postMessage({ erro: e.message, status: e instanceof ErroFicha ? e.status : 0 });
  }
}

module.exports = { lerFichaNoFio, PRAZO_MS };
