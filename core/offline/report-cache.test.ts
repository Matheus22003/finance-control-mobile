import { afterEach, describe, expect, it, vi } from 'vitest';

const files = vi.hoisted(() => new Map<string, string>());
const directories = vi.hoisted(() => new Set<string>());

vi.mock('expo-file-system', () => {
  class Directory {
    path: string;
    constructor(...parts: Array<string | { path: string }>) {
      this.path = parts.map(part => (typeof part === 'string' ? part : part.path)).join('/');
    }
    get exists() { return directories.has(this.path); }
    create() { directories.add(this.path); }
  }
  class File {
    path: string;
    constructor(...parts: Array<string | { path: string }>) {
      this.path = parts.map(part => (typeof part === 'string' ? part : part.path)).join('/');
    }
    get exists() { return files.has(this.path); }
    create(init?: { overwrite?: boolean }) { if (!files.has(this.path) || init?.overwrite) files.set(this.path, ''); }
    async text() {
      const value = files.get(this.path);
      if (value === undefined) throw new Error('arquivo inexistente');
      return value;
    }
    async write(content: string) { files.set(this.path, content); }
    delete() { files.delete(this.path); }
  }
  return { Directory, File, Paths: { document: '/documentos' } };
});

import { createMemoryReportCache, createReportCache } from './report-cache';
import type { ReportOverview } from '@/core/api/finance-api';

const report = {
  fromMonth: '2026-07', toMonth: '2026-12', monthCount: 6, generatedAt: '2026-12-23T10:00:00Z',
  finance: { totalIncome: 100, totalExpenses: 40, balance: 60, savingsRatePercentage: 60, incomeCount: 1, expenseCount: 1, months: [], expenseCategories: [], topExpenses: [] },
  highlights: { averageMonthlyIncome: 16.67, averageMonthlyExpenses: 6.67, bestBalanceMonth: '2026-12', highestExpenseCategory: null },
  debts: { totalVolume: 0, totalOwed: 0, totalToReceive: 0, openDebtsCount: 0, paidDebtsCount: 0, months: [], categories: [], topDebts: [] },
} as ReportOverview;

afterEach(() => {
  files.clear();
  directories.clear();
});

describe('last loaded report cache', () => {
  it('keeps one report per account and never mixes accounts', async () => {
    const cache = createReportCache();
    const entry = { from: '2026-07', to: '2026-12', savedAt: '2026-12-23T10:00:00Z', report };
    await cache.save('user-a', entry);

    expect(await cache.load('user-a')).toEqual(entry);
    expect(await cache.load('user-b')).toBeNull();
    expect([...files.keys()]).toEqual(['/documentos/offline-reports/report-user-a.json']);
  });

  it('sanitizes account ids used in file names', async () => {
    const cache = createReportCache();
    await cache.save('a/b:c', { from: '2026-07', to: '2026-12', savedAt: '2026-12-23T10:00:00Z', report });
    expect([...files.keys()]).toEqual(['/documentos/offline-reports/report-a_b_c.json']);
  });

  it('ignores missing, corrupted or incomplete files instead of throwing', async () => {
    const cache = createReportCache();
    expect(await cache.load('user-a')).toBeNull();
    files.set('/documentos/offline-reports/report-user-a.json', 'isto não é json');
    expect(await cache.load('user-a')).toBeNull();
    files.set('/documentos/offline-reports/report-user-a.json', JSON.stringify({ from: '2026-07', to: '2026-12', savedAt: 'x', report: { finance: {} } }));
    expect(await cache.load('user-a')).toBeNull();
  });

  it('item 14 (C6): o ficheiro identifica a conta dona e recusa um relatório copiado de outra conta', async () => {
    const cache = createReportCache();
    await cache.save('user-a', { from: '2026-07', to: '2026-12', savedAt: '2026-12-23T10:00:00Z', report });
    expect(JSON.parse(files.get('/documentos/offline-reports/report-user-a.json')!).userId).toBe('user-a');
    // Cópia do relatório de A com o nome de B: o conteúdo ainda diz user-a, por isso é recusado.
    files.set('/documentos/offline-reports/report-user-b.json', files.get('/documentos/offline-reports/report-user-a.json')!);
    expect(await cache.load('user-b')).toBeNull();
    expect(await cache.load('user-a')).not.toBeNull();
  });

  it('item 14 (O4): remove apaga o relatório guardado da conta e não toca nas outras', async () => {
    const cache = createReportCache();
    const entry = { from: '2026-07', to: '2026-12', savedAt: '2026-12-23T10:00:00Z', report };
    await cache.save('user-a', entry);
    await cache.save('user-b', entry);
    await cache.remove!('user-a');
    expect(await cache.load('user-a')).toBeNull();
    expect(await cache.load('user-b')).not.toBeNull();
    await expect(cache.remove!('user-a')).resolves.toBeUndefined();
    const memory = createMemoryReportCache();
    await memory.save('user-a', entry);
    await memory.remove!('user-a');
    expect(await memory.load('user-a')).toBeNull();
  });

  it('provides a memory cache for when the file module is unavailable', async () => {
    const cache = createMemoryReportCache();
    const entry = { from: '2026-07', to: '2026-12', savedAt: '2026-12-23T10:00:00Z', report };
    expect(await cache.load('user-a')).toBeNull();
    await cache.save('user-a', entry);
    expect(await cache.load('user-a')).toEqual(entry);
    expect(cache.data['user-a']).toEqual(entry);
  });
});
