// CSV para Excel em português: separador ";", BOM UTF-8 e quebra CRLF. Sem dependência de HTTP.
// Células que começam com = + - @ (ou tab/CR) ganham um apóstrofo na frente, para a planilha não
// executar como fórmula (CSV injection). Números entram já formatados.

export type Cell = string | number | null;

const FORMULA_START = /^[=+\-@\t\r]/;

const cell = (value: Cell): string => {
  if (value === null) return '';
  const text = typeof value === 'number' ? String(value) : value;
  const safe = typeof value === 'string' && FORMULA_START.test(text) ? `'${text}` : text;
  return /[";\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

export const toCsv = (header: readonly string[], rows: readonly (readonly Cell[])[]): string =>
  `﻿${[header, ...rows].map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`;

// 123456 → "1234,56" (sem separador de milhar, para a planilha ler como número).
export const brl = (cents: number): string =>
  `${cents < 0 ? '-' : ''}${Math.trunc(Math.abs(cents) / 100)},${String(Math.abs(cents) % 100).padStart(2, '0')}`;
