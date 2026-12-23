import { describe, expect, it } from 'vitest';

import { buildFinanceRows, offlineStatusLabel, pendingSubtitle, pendingTitle, sumExpenses } from './view';
import type { OfflineCreateItem, OfflineDeleteItem, OfflineItem } from './types';

const serverExpense = { id: 'exp-1', description: 'Mercado ficticio', amount: 100, transactionDate: '2026-12-10', category: 'FOOD' };
const serverIncome = { id: 'inc-1', description: 'Salario ficticio', amount: 1000, transactionDate: '2026-12-05' };
const serverExpenseNextMonth = { id: 'exp-2', description: 'Janeiro ficticio', amount: 50, transactionDate: '2027-01-02', category: 'OTHER' };

function createItem(overrides: Partial<OfflineCreateItem> = {}): OfflineCreateItem {
  return {
    op: 'create',
    id: 'local:1',
    resource: 'expense',
    payload: { description: 'Padaria ficticia', amount: 25, transactionDate: '2026-12-24', category: 'FOOD' },
    idempotencyKey: 'key-1',
    status: 'pending',
    attempts: 0,
    createdAt: '2026-12-24T10:00:00Z',
    ...overrides,
  };
}

function deleteItem(overrides: Partial<OfflineDeleteItem> = {}): OfflineDeleteItem {
  return {
    op: 'delete',
    id: 'delete:1',
    resource: 'expense',
    serverId: 'exp-1',
    summary: { description: 'Mercado ficticio', amount: 100, transactionDate: '2026-12-10' },
    status: 'pending',
    attempts: 0,
    createdAt: '2026-12-24T10:00:00Z',
    ...overrides,
  };
}

const money = (amount: number) => `R$${amount}`;

describe('finance rows with offline items', () => {
  it('keeps server entries in server order when there is nothing queued', () => {
    const rows = buildFinanceRows([serverExpense, serverIncome], [], '2026-12');
    expect(rows.map(row => row.id)).toEqual(['exp-1', 'inc-1']);
    expect(rows.every(row => row.badge === undefined && !row.local)).toBe(true);
  });

  it('adds pending local creates of the month with a status badge and sums them in the expenses total', () => {
    const item = createItem();
    const rows = buildFinanceRows([serverExpense, serverIncome], [item], '2026-12');
    const local = rows.find(row => row.local)!;
    expect(local.id).toBe('local:1');
    expect(local.badge).toEqual({ status: 'pending', label: 'aguardando sincronizar' });
    expect(local.entry).toMatchObject({ description: 'Padaria ficticia', amount: 25, category: 'FOOD' });
    expect(sumExpenses(rows)).toBe(125);
  });

  it('shows sending and failed labels distinctly', () => {
    const rows = buildFinanceRows([], [createItem({ status: 'sending' }), createItem({ id: 'local:2', status: 'failed' })], '2026-12');
    expect(rows.map(row => row.badge?.label)).toEqual(['enviando', 'não sincronizou']);
    expect(offlineStatusLabel).toEqual({ pending: 'aguardando sincronizar', sending: 'enviando', failed: 'não sincronizou' });
  });

  it('keeps a server entry in place with the queue badge while its removal is pending or sending, still counted in the total', () => {
    for (const status of ['pending', 'sending'] as const) {
      const deletion = deleteItem({ status });
      const rows = buildFinanceRows([serverExpense, serverIncome], [deletion], '2026-12');
      expect(rows.map(row => row.id)).toEqual(['exp-1', 'inc-1']);
      const row = rows.find(entry => entry.id === 'exp-1')!;
      // A linha não some nem o total cai antes de a remoção ser confirmada: fica no lugar com o selo.
      expect(row.item).toBe(deletion);
      expect(row.badge).toEqual({ status, label: offlineStatusLabel[status] });
      expect(row.settled).toBeUndefined();
      expect(sumExpenses(rows)).toBe(100);
    }
  });

  it('brings the server entry back with a failed badge when the removal did not sync', () => {
    const deletion = deleteItem({ status: 'failed', error: 'mudou em outro aparelho' });
    const rows = buildFinanceRows([serverExpense, serverIncome], [deletion], '2026-12');
    const row = rows.find(entry => entry.id === 'exp-1')!;
    expect(row.local).toBe(false);
    expect(row.item).toBe(deletion);
    expect(row.badge).toEqual({ status: 'failed', label: 'não sincronizou' });
    expect(sumExpenses(rows)).toBe(100);
  });

  it('keeps a server income whose removal is pending in place using its own resource', () => {
    const deletion = deleteItem({ id: 'delete:2', resource: 'income', serverId: 'inc-1', summary: { description: 'Salario ficticio', amount: 1000, transactionDate: '2026-12-05' } });
    const rows = buildFinanceRows([serverExpense, serverIncome], [deletion], '2026-12');
    expect(rows.map(row => row.id)).toEqual(['exp-1', 'inc-1']);
    const row = rows.find(entry => entry.id === 'inc-1')!;
    expect(row.item).toBe(deletion);
    expect(row.badge).toEqual({ status: 'pending', label: 'aguardando sincronizar' });
    expect(sumExpenses(rows)).toBe(100);
  });

  it('takes the server entry out of the list and of the total as soon as its removal leaves the queue (confirmed)', () => {
    // Confirmada, a remoção sai da fila; a tela desenha o espaço inerte por alguns segundos e
    // o total já não conta o valor.
    const rows = buildFinanceRows([serverExpense, serverIncome], [], '2026-12');
    expect(rows.map(row => row.id)).toEqual(['exp-1', 'inc-1']);
    expect(rows.every(row => row.badge === undefined && row.item === undefined)).toBe(true);
    expect(sumExpenses(rows)).toBe(100);
  });

  it('lists a local create of another month only when that month is selected', () => {
    const item = createItem({ payload: { description: 'Viagem ficticia', amount: 300, transactionDate: '2027-01-15', category: 'LEISURE' } });
    expect(buildFinanceRows([serverExpense], [item], '2026-12').map(row => row.id)).toEqual(['exp-1']);
    const january = buildFinanceRows([serverExpenseNextMonth], [item], '2027-01');
    expect(january.map(row => row.id)).toEqual(['local:1', 'exp-2']);
    expect(sumExpenses(january)).toBe(350);
  });

  it('does not count local income in the expenses total', () => {
    const item = createItem({ resource: 'income', payload: { description: 'Freela ficticio', amount: 400, transactionDate: '2026-12-24' } });
    const rows = buildFinanceRows([serverExpense], [item], '2026-12');
    expect(rows.find(row => row.local)!.entry).toMatchObject({ description: 'Freela ficticio', amount: 400 });
    expect('category' in rows.find(row => row.local)!.entry).toBe(false);
    expect(sumExpenses(rows)).toBe(100);
  });

  it('describes pending items for the Pendencias area', () => {
    const create = createItem();
    const removal = deleteItem();
    expect(pendingTitle(create)).toBe('Padaria ficticia');
    expect(pendingSubtitle(create, money)).toBe('Despesa · R$25 · 2026-12-24');
    expect(pendingTitle(removal)).toBe('Remover: Mercado ficticio');
    expect(pendingSubtitle(removal, money)).toBe('Remoção de despesa · R$100 · 2026-12-10');
    const items: OfflineItem[] = [create, removal];
    expect(items).toHaveLength(2);
  });
});
