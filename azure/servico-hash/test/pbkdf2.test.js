'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const p = require('../pbkdf2');

test('gera e verifica a mesma password', () => {
  const r = p.gerar('Ficha04-Teste!');
  assert.strictEqual(r.algoritmo, 'PBKDF2-SHA256');
  assert.strictEqual(r.iteracoes, 600000);
  assert.strictEqual(Buffer.from(r.salt, 'base64').length, 16);
  assert.ok(p.verificar('Ficha04-Teste!', r.salt, r.hash, r.iteracoes));
  assert.ok(!p.verificar('ficha04-teste!', r.salt, r.hash, r.iteracoes));
});

test('o mesmo texto com salts diferentes dá hashes diferentes', () => {
  assert.notStrictEqual(p.gerar('igual12345').hash, p.gerar('igual12345').hash);
});

test('vetor de referência do RFC 7914 (PBKDF2-HMAC-SHA256, 1 iteração)', () => {
  const dk = crypto.pbkdf2Sync('passwd', 'salt', 1, 64, 'sha256').toString('hex');
  assert.strictEqual(dk.slice(0, 32), '55ac046e56e3089fec1691c22544b605');
});

test('valida a password e os parâmetros', () => {
  assert.ok(p.validarPassword('curta'));
  // NIST SP 800-63B rev. 4: 14 carateres recusa, 15 aceita, 128 aceita, 129 recusa
  assert.ok(p.validarPassword('a'.repeat(14)));
  assert.strictEqual(p.validarPassword('a'.repeat(15)), null);
  assert.strictEqual(p.validarPassword('a'.repeat(128)), null);
  assert.ok(p.validarPassword('a'.repeat(129)));
  assert.ok(p.validarPassword('comprida1'));
  // carateres fora do plano básico (emoji) contam como um: 8 emoji são 16 unidades UTF-16 mas 8 carateres
  assert.ok(p.validarPassword('\u{1F511}'.repeat(8)));
  assert.strictEqual(p.validarPassword('\u{1F511}'.repeat(15)), null);
  assert.strictEqual(p.validarPassword('\u{1F511}'.repeat(128)), null);
  assert.throws(() => p.verificar('x', 'c2FsdHNhbHQ=', 'AAAA', 600000));
  assert.throws(() => p.verificar('x', 'c2FsdHNhbHQ=', Buffer.alloc(32).toString('base64'), 10));
});
