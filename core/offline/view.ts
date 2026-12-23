import { isExpense, type Expense, type Income } from '@/core/api/finance-api';

import { toLocalEntry } from './controller';
import type { OfflineDeleteItem, OfflineItem, OfflineResource, OfflineSyncStatus } from './types';

export const offlineStatusLabel: Record<OfflineSyncStatus, string> = {
  pending: 'aguardando sincronizar',
  sending: 'enviando',
  failed: 'não sincronizou',
};

export type FinanceRow = {
  key: string;
  id: string;
  local: boolean;
  resource: OfflineResource;
  entry: Income | Expense;
  /** Operação da fila ligada a esta linha: a criação local ou a remoção que falhou. */
  item?: OfflineItem;
  badge?: { status: OfflineSyncStatus; label: string };
  /** Espaço inerte "Removido": a remoção foi confirmada e a linha só ocupa o lugar até a janela acabar. */
  settled?: boolean;
};

export function monthOfDate(isoDate: string): string {
  return isoDate.slice(0, 7);
}

export function resourceLabel(resource: OfflineResource): string {
  return resource === 'expense' ? 'Despesa' : 'Receita';
}

/**
 * Linhas que a tela de Finanças mostra no mês: lançamentos do servidor (que já vêm filtrados pelo
 * mês selecionado) menos os que têm remoção aguardando ou em envio, mais as criações ainda locais
 * daquele mês, com o estado de sincronização. Uma remoção que falhou devolve o lançamento à lista
 * com o selo.
 */
export function buildFinanceRows(serverEntries: Array<Income | Expense>, items: OfflineItem[], month: string): FinanceRow[] {
  const deletions = new Map<string, OfflineDeleteItem>();
  for (const item of items) {
    if (item.op === 'delete') deletions.set(item.serverId, item);
  }
  const rows: FinanceRow[] = [];
  for (const item of items) {
    if (item.op !== 'create') continue;
    if (monthOfDate(item.payload.transactionDate) !== month) continue;
    rows.push({
      key: `local:${item.id}`,
      id: item.id,
      local: true,
      resource: item.resource,
      entry: toLocalEntry(item) as Income | Expense,
      item,
      badge: { status: item.status, label: offlineStatusLabel[item.status] },
    });
  }
  for (const entry of serverEntries) {
    const deletion = deletions.get(entry.id);
    const resource: OfflineResource = isExpense(entry) ? 'expense' : 'income';
    const row: FinanceRow = { key: `server:${entry.id}`, id: entry.id, local: false, resource, entry };
    if (deletion) {
      // A remoção ainda aguardando/enviando não esconde a linha: ela continua no lugar com o
      // selo do estado (é para isso que serve o estado da fila). Confirmada, sai da fila e a
      // tela mostra o espaço inerte "Removido". Só a que falhou volta a ser ação nas Pendências.
      row.item = deletion;
      row.badge = { status: deletion.status, label: offlineStatusLabel[deletion.status] };
    }
    rows.push(row);
  }
  rows.sort((a, b) => {
    const byDate = b.entry.transactionDate.localeCompare(a.entry.transactionDate);
    if (byDate !== 0) return byDate;
    if (a.local === b.local) return 0;
    return a.local ? -1 : 1;
  });
  return rows;
}

export function sumExpenses(rows: FinanceRow[]): number {
  return rows.filter(row => isExpense(row.entry)).reduce((sum, row) => sum + Number(row.entry.amount), 0);
}

export function pendingTitle(item: OfflineItem): string {
  return item.op === 'create' ? item.payload.description : `Remover: ${item.summary.description}`;
}

export function pendingSubtitle(item: OfflineItem, formatMoney: (amount: number) => string): string {
  if (item.op === 'create') {
    return `${resourceLabel(item.resource)} · ${formatMoney(item.payload.amount)} · ${item.payload.transactionDate}`;
  }
  return `Remoção de ${resourceLabel(item.resource).toLowerCase()} · ${formatMoney(item.summary.amount)} · ${item.summary.transactionDate}`;
}
