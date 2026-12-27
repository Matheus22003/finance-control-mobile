import { describe, expect, it } from 'vitest';

import { buildFinanceRows, isConflictItem, offlineStatusLabel, pendingCardSubtitle, pendingSubtitle, pendingTitle, sumExpenses } from './view';
import type { OfflineCreateItem, OfflineDeleteItem, OfflineItem, OfflineUpdateItem } from './types';

const serverExpense = { id: 'exp-1', description: 'Mercado ficticio', amount: 100, transactionDate: '2026-12-10', category: 'FOOD', updatedAt: '2026-12-10T08:00:00Z' };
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

  it('takes a server entry out of the list and of the total while its removal is pending or sending (it lives only in Pendencias)', () => {
    for (const status of ['pending', 'sending'] as const) {
      const deletion = deleteItem({ status });
      const rows = buildFinanceRows([serverExpense, serverIncome], [deletion], '2026-12');
      expect(rows.map(row => row.id)).toEqual(['inc-1']);
      expect(rows.some(row => row.id === 'exp-1')).toBe(false);
      expect(sumExpenses(rows)).toBe(0);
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
    expect(rows.map(entry => entry.id)).toEqual(['exp-1', 'inc-1']);
  });

  it('keeps a server income whose removal is pending out of the list using its own resource', () => {
    const deletion = deleteItem({ id: 'delete:2', resource: 'income', serverId: 'inc-1', summary: { description: 'Salario ficticio', amount: 1000, transactionDate: '2026-12-05' } });
    const rows = buildFinanceRows([serverExpense, serverIncome], [deletion], '2026-12');
    expect(rows.map(row => row.id)).toEqual(['exp-1']);
    expect(rows.some(row => row.id === 'inc-1')).toBe(false);
    expect(sumExpenses(rows)).toBe(100);
  });

  it('keeps the server entry out of the list and of the total as soon as its removal leaves the queue (confirmed)', () => {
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
    expect(pendingSubtitle(create, money)).toBe('Despesa · R$25 · 24/12/2026');
    expect(pendingTitle(removal)).toBe('Remover: Mercado ficticio');
    expect(pendingSubtitle(removal, money)).toBe('Remoção de despesa · R$100 · 10/12/2026');
    const items: OfflineItem[] = [create, removal];
    expect(items).toHaveLength(2);
  });

  // UX-004: o mesmo lançamento aparecia com duas datas na mesma tela — «25/12/2026» na linha
  // da lista e «2026-12-25» no cartão de Pendências. O cartão passa a usar a mesma grafia.
  it('writes the date of every pending operation as dd/mm/aaaa, like the month list (UX-004)', () => {
    const create = createItem();
    const removal = deleteItem();
    const update: OfflineUpdateItem = {
      op: 'update', id: 'update:1', resource: 'expense', serverId: 'exp-1', expectedUpdatedAt: '2026-12-10T08:00:00Z',
      payload: { description: 'Mercado editado', amount: 120, transactionDate: '2026-12-10', category: 'FOOD' },
      status: 'pending', attempts: 0, createdAt: '2026-12-10T09:00:00Z',
    };
    for (const subtitle of [pendingSubtitle(create, money), pendingSubtitle(removal, money), pendingSubtitle(update, money)]) {
      expect(subtitle).toMatch(/\d{2}\/\d{2}\/\d{4}$/);
      expect(subtitle).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    }
  });

  describe('pending edits', () => {
    const update = (overrides: Partial<OfflineUpdateItem> = {}): OfflineUpdateItem => ({
      op: 'update',
      id: 'update:1',
      resource: 'expense',
      serverId: 'exp-1',
      expectedUpdatedAt: '2026-12-10T10:00:00Z',
      payload: { description: 'Mercado editado', amount: 120, transactionDate: '2026-12-10', category: 'FOOD' },
      status: 'pending',
      attempts: 0,
      createdAt: '2026-12-24T10:00:00Z',
      ...overrides,
    });

    it('shows the new content of an unsent edit with a badge and keeps the server updatedAt for the delete reference', () => {
      const rows = buildFinanceRows([serverExpense, serverIncome], [update()], '2026-12');
      const row = rows.find(entry => entry.id === 'exp-1')!;
      expect(row.badge).toEqual({ status: 'pending', label: 'aguardando sincronizar' });
      expect(row.entry).toMatchObject({ description: 'Mercado editado', amount: 120, transactionDate: '2026-12-10', category: 'FOOD', updatedAt: '2026-12-10T08:00:00Z' });
      expect(row.conflict).toBeUndefined();
      expect(sumExpenses(rows)).toBe(120);
      // O lançamento continua na lista do mês de origem, sem duplicar.
      expect(rows.filter(entry => entry.id === 'exp-1')).toHaveLength(1);
    });

    it('shows sending and failed edits with distinct labels', () => {
      const sending = buildFinanceRows([serverExpense], [update({ status: 'sending' })], '2026-12').find(row => row.id === 'exp-1')!;
      expect(sending.badge?.label).toBe('enviando');
      const failed = buildFinanceRows([serverExpense], [update({ status: 'failed', error: 'x', errorKind: 'retryable' })], '2026-12').find(row => row.id === 'exp-1')!;
      expect(failed.badge?.label).toBe('não sincronizou');
      expect(failed.conflict).toBeUndefined();
    });

    it('shows the server version with a conflict badge when the edit is in conflict', () => {
      const conflictItem = update({
        status: 'failed',
        errorKind: 'conflict',
        error: 'Este lançamento mudou em outro aparelho. Escolha qual versão manter.',
        conflict: {
          itemId: 'update:1',
          local: { description: 'Mercado editado', amount: 120, transactionDate: '2026-12-10', category: 'FOOD' },
          server: { description: 'Mercado do servidor', amount: 150, transactionDate: '2026-12-11', category: 'OTHER' },
          serverUpdatedAt: '2026-12-24T12:00:00Z',
        },
      });
      const rows = buildFinanceRows([serverExpense], [conflictItem], '2026-12');
      const row = rows.find(entry => entry.id === 'exp-1')!;
      expect(row.conflict).toBe(true);
      expect(row.badge).toEqual({ status: 'failed', label: 'conflito' });
      expect(row.entry).toMatchObject({ description: 'Mercado ficticio', amount: 100 });
      expect(row.item).toBe(conflictItem);
      expect(sumExpenses(rows)).toBe(100);
    });

    it('keeps an edit visible for a server income using the income shape without category', () => {
      const rows = buildFinanceRows([serverIncome], [update({ resource: 'income', serverId: 'inc-1', payload: { description: 'Salario editado', amount: 1200, transactionDate: '2026-12-06' } })], '2026-12');
      const row = rows.find(entry => entry.id === 'inc-1')!;
      expect(row.entry).toMatchObject({ description: 'Salario editado', amount: 1200, transactionDate: '2026-12-06' });
      expect('category' in row.entry).toBe(false);
      expect(sumExpenses(rows)).toBe(0);
    });

    it('describes a pending edit and recognizes conflict items', () => {
      expect(pendingTitle(update())).toBe('Alteração: Mercado editado');
      expect(pendingSubtitle(update(), money)).toBe('Nova versão · R$120 · 10/12/2026');
      expect(isConflictItem(update())).toBe(false);
      expect(isConflictItem(update({ errorKind: 'conflict', conflict: { itemId: 'update:1', local: { description: 'a', amount: 1, transactionDate: '2026-12-10' }, server: { description: 'b', amount: 2, transactionDate: '2026-12-11' } } }))).toBe(true);
      const conflictedDelete = deleteItem({ status: 'failed', errorKind: 'conflict', conflict: { itemId: 'delete:1', local: { description: 'Mercado ficticio', amount: 100, transactionDate: '2026-12-10' }, server: { description: 'Mercado outro', amount: 110, transactionDate: '2026-12-10' }, serverUpdatedAt: '2026-12-24T12:00:00Z' } });
      expect(isConflictItem(conflictedDelete)).toBe(true);
      const rows = buildFinanceRows([serverExpense], [conflictedDelete], '2026-12');
      expect(rows[0]).toMatchObject({ id: 'exp-1', conflict: true, badge: { status: 'failed', label: 'conflito' } });
      expect(rows[0]!.entry).toMatchObject({ description: 'Mercado ficticio' });
    });

    it('shows a removal that failed without conflict back in its original position with the failed badge and counted in the total', () => {
      const failedDelete = deleteItem({ status: 'failed', errorKind: 'retryable', attempts: 4, error: 'O servidor recusou a remoção.' });
      const rows = buildFinanceRows([serverExpense, serverIncome], [failedDelete], '2026-12');
      expect(rows.map(row => row.id)).toEqual(['exp-1', 'inc-1']);
      expect(rows[0]).toMatchObject({ id: 'exp-1', badge: { status: 'failed', label: 'não sincronizou' }, item: failedDelete });
      expect(rows[0]!.conflict).toBe(false);
      expect(sumExpenses(rows)).toBe(100);
    });
  });

  describe('U6-3t: frase do topo do cartão de Pendências', () => {
    const ONLINE_SENDING = 'Estes lançamentos serão enviados ao servidor em instantes.';
    const OFFLINE_SENDING = 'Sem conexão com o servidor. Estes lançamentos estão guardados neste aparelho e serão enviados quando a rede voltar.';
    const failedCreate = (overrides: Partial<OfflineCreateItem> = {}) => createItem({ status: 'failed', attempts: 4, errorKind: 'retryable', error: 'O servidor não respondeu corretamente. Tente novamente.', ...overrides });
    const failedDelete = deleteItem({ status: 'failed', attempts: 4, errorKind: 'retryable', error: 'O servidor não respondeu corretamente. Tente novamente.' });
    const failedEdit: OfflineUpdateItem = {
      op: 'update',
      id: 'update:2',
      resource: 'expense',
      serverId: 'exp-1',
      expectedUpdatedAt: '2026-12-10T10:00:00Z',
      payload: { description: 'Mercado editado', amount: 120, transactionDate: '2026-12-10', category: 'FOOD' },
      status: 'failed',
      attempts: 4,
      errorKind: 'conflict',
      error: 'Este lançamento mudou em outro aparelho. Escolha qual versão manter.',
      conflict: {
        itemId: 'update:2',
        local: { description: 'Mercado editado', amount: 120, transactionDate: '2026-12-10', category: 'FOOD' },
        server: { description: 'Mercado do servidor', amount: 150, transactionDate: '2026-12-11', category: 'OTHER' },
        serverUpdatedAt: '2026-12-24T12:00:00Z',
      },
      createdAt: '2026-12-24T10:00:00Z',
    };

    it('keeps the online promise while every visible item is still on its way', () => {
      expect(pendingCardSubtitle([], false)).toBe(ONLINE_SENDING);
      expect(pendingCardSubtitle([createItem()], false)).toBe(ONLINE_SENDING);
      // Em espera da próxima tentativa automática: a fila ainda vai reenviar sozinha.
      const waiting = createItem({ attempts: 1, error: 'O servidor não respondeu corretamente. Tente novamente.', errorKind: 'retryable', nextAttemptAt: '2026-12-26T12:00:10Z' });
      expect(pendingCardSubtitle([waiting], false)).toBe(ONLINE_SENDING);
      expect(pendingCardSubtitle([createItem(), createItem({ id: 'local:2' })], true)).toBe(OFFLINE_SENDING);
    });

    it('a failed item no longer promises sending and does not repeat the row error', () => {
      for (const failed of [failedCreate(), failedDelete, failedEdit]) {
        const phrase = pendingCardSubtitle([failed], false);
        expect(phrase).toBe('Não foi possível enviar 1 lançamento.');
        expect(phrase).not.toContain('instantes');
        expect(phrase).not.toContain('serão enviados');
        expect(phrase).not.toContain(failed.error!);
        // E nem sequer offline: offline com falha também não pode prometer envio.
        expect(pendingCardSubtitle([failed], true)).toBe(phrase);
      }
    });

    it('counts only what cannot be sent, including when it shares the card with items still on their way', () => {
      expect(pendingCardSubtitle([failedCreate(), failedCreate({ id: 'local:2' })], false)).toBe('Não foi possível enviar 2 lançamentos.');
      expect(pendingCardSubtitle([createItem(), failedCreate(), failedDelete, createItem({ id: 'local:3' })], false)).toBe('Não foi possível enviar 2 lançamentos.');
      expect(pendingCardSubtitle([createItem(), createItem({ id: 'local:3' })], false)).toBe(ONLINE_SENDING);
    });
  });
});
