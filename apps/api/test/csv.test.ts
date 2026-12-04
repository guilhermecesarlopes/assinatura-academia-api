import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { brl, toCsv } from '../src/services/csv';

describe('CSV', () => {
  it('BOM, separador ";", CRLF e aspas', () => {
    expect(
      toCsv(
        ['a', 'b'],
        [
          ['x;y', 'diz "oi"'],
          [1, null],
        ],
      ),
    ).toBe('﻿a;b\r\n"x;y";"diz ""oi"""\r\n1;\r\n');
  });
  it('neutraliza fórmula (CSV injection)', () => {
    expect(toCsv(['a'], [['=HYPERLINK("x")'], ['+1'], ['-2'], ['@SUM']])).toBe(
      '﻿a\r\n"\'=HYPERLINK(""x"")"\r\n\'+1\r\n\'-2\r\n\'@SUM\r\n',
    );
  });
  it('valor em reais com vírgula', () => {
    expect([brl(0), brl(5), brl(12345), brl(100000), brl(-150)]).toEqual([
      '0,00',
      '0,05',
      '123,45',
      '1000,00',
      '-1,50',
    ]);
  });
});

describe('relatórios (admin)', () => {
  const env = {
    DATABASE_URL: 'postgresql://test',
    APP_VERSION: 'test',
    ALLOWED_ORIGIN: 'http://localhost:3000',
    BETTER_AUTH_SECRET: 'x'.repeat(40),
    BETTER_AUTH_URL: 'http://localhost:8787',
    APPMAX_AUTH_URL: 'https://auth.sandboxappmax.com.br',
    APPMAX_API_URL: 'https://api.sandboxappmax.com.br',
    APPMAX_SCRIPT_URL: 'https://scripts.sandboxappmax.com.br/appmax.min.js',
  };
  const as = (role: 'admin' | 'athlete') =>
    createApp({
      resolveSession: async () => ({ id: 'u', role, status: 'active' }),
      gymRoleOf: async () => null,
    });
  it('atleta 403; datas inválidas 400', async () => {
    expect(
      (
        await as('athlete').request(
          '/admin/reports/revenue.csv?from=2026-01-01&to=2026-01-31',
          {},
          env,
        )
      ).status,
    ).toBe(403);
    for (const q of [
      '',
      '?from=2026-02-01&to=2026-01-01',
      '?from=2025-01-01&to=2026-06-01',
      '?from=01/01/2026&to=2026-01-31',
    ]) {
      expect((await as('admin').request(`/admin/reports/payouts.csv${q}`, {}, env)).status).toBe(
        400,
      );
    }
  });
});
