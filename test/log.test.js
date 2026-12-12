// Tests dos flags de debug (--debug / --visible / --timeout): deben retirarse de argv
// para non confundirse cos argumentos posicionais (concello.json / nome_db).
import { test, expect } from 'bun:test';

const { extraerFlags } = require('../lib/log');

test('sen flags mantén os argumentos posicionais', () => {
  const r = extraerFlags(['bun', 'script.js', 'ames.json']);
  expect(r.resto).toEqual(['bun', 'script.js', 'ames.json']);
  expect(r.debug).toBe(false);
  // por defecto headless: o UA reescríbese no lanzamento para non ser bloqueado polo WAF
  expect(r.visible).toBe(false);
  expect(r.timeoutMs).toBeNull();
});

test('--debug e debug=true activan o modo debug e retíranse de argv', () => {
  expect(extraerFlags(['bun', 's.js', 'ames.json', '--debug']).debug).toBe(true);
  expect(extraerFlags(['bun', 's.js', 'ames.json', 'debug=true']).debug).toBe(true);
  const r = extraerFlags(['bun', 's.js', 'ames.json', '--debug']);
  expect(r.resto).toEqual(['bun', 's.js', 'ames.json']);
});

test('--visible activa a ventá do navegador', () => {
  const r = extraerFlags(['bun', 's.js', 'ames.json', '--visible']);
  expect(r.visible).toBe(true);
  expect(r.resto).toEqual(['bun', 's.js', 'ames.json']);
});

test('--timeout=N exprésase en milisegundos', () => {
  const r = extraerFlags(['bun', 's.js', 'ames.json', '--timeout=90']);
  expect(r.timeoutMs).toBe(90000);
  expect(r.resto).toEqual(['bun', 's.js', 'ames.json']);
});

test('non confunde o nome da BD co flag de debug', () => {
  // "debug=true" como argv[3] NON debe quedar como nome de base de datos
  const r = extraerFlags(['bun', 's.js', 'ames.json', 'debug=true', 'ames_db']);
  expect(r.resto).toEqual(['bun', 's.js', 'ames.json', 'ames_db']);
  expect(r.debug).toBe(true);
});
