// Tests do validador de PDF: evita gardar HTML de erro (ex.: "Request Rejected" do WAF) como .pdf.
import { test, expect } from 'bun:test';

const { isPDFBuffer } = require('../lib/baixaLinkPDF2');

test('isPDFBuffer acepta un PDF real', () => {
  expect(isPDFBuffer(Buffer.from('%PDF-1.5\n...'))).toBe(true);
  expect(isPDFBuffer(Buffer.from('%PDF-1.4'))).toBe(true);
});

test('isPDFBuffer rexeita HTML de erro do WAF', () => {
  const html = Buffer.from('<html><head><title>Request Rejected</title></head></html>');
  expect(isPDFBuffer(html)).toBe(false);
});

test('isPDFBuffer rexeita baleiro, curto ou nulo', () => {
  expect(isPDFBuffer(Buffer.alloc(0))).toBe(false);
  expect(isPDFBuffer(Buffer.from('%PD'))).toBe(false);
  expect(isPDFBuffer(null)).toBe(false);
  expect(isPDFBuffer(undefined)).toBe(false);
});
