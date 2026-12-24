import { isExpense, type Expense, type Income } from '@/core/api/finance-api';

import { toLocalEntry } from './controller';
import type { OfflineConflict, OfflineDeleteItem, OfflineItem, OfflineResource, OfflineSyncStatus, OfflineUpdateItem } from './types';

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
  /** Operação da fila ligada a esta linha: a criação local, a edição ou a remoção. */
  item?: OfflineItem;
  badge?: { status: OfflineSyncStatus; label: string };
  /** Edição com conflito: a linha mostra o que está no servidor e abre a comparação ao tocar. */
  conflict?: boolean;
  /** Espaço inerte "Removido": a remoção foi confirmada e a linha só ocupa o lugar até a janela acabar. */
  settled?: boolean;
};

export function monthOfDate(isoDate: string): string {
  return isoDate.slice(0, 7);
}

export function resourceLabel(resource: OfflineResource): string {
  return resource === 'expense' ? 'Despesa' : 'Receita';
}

function localEntryFromUpdate(item: OfflineUpdateItem, original: Income | Expense): Income | Expense {
  const base: Record<string, unknown> = { ...original, ...item.payload, id: item.serverId };
  if (item.resource === 'income') delete base.category;
  else if (!base.category) base.category = 'OTHER';
  return base as Income | Expense;
}

/**
 * Linhas que a tela de Finanças mostra no mês: lançamentos do servidor (que já vêm filtrados pelo
 * mês selecionado) menos os que têm remoção aguardando ou em envio, mais as criações ainda locais
 * daquele mês, com o estado de sincronização. Uma edição ainda não enviada aparece com o conteúdo
 * novo e o selo; uma edição com conflito mostra o que está no servidor e sinaliza o conflito.
 * Uma remoção que falhou devolve o lançamento à lista com o selo.
 */
export function buildFinanceRows(serverEntries: Array<Income | Expense>, items: OfflineItem[], month: string): FinanceRow[] {
  const deletions = new Map<string, OfflineDeleteItem>();
  const updates = new Map<string, OfflineUpdateItem>();
  for (const item of items) {
    if (item.op === 'delete') deletions.set(item.serverId, item);
    if (item.op === 'update') updates.set(item.serverId, item);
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
    const update = updates.get(entry.id);
    if (update) {
      if (update.errorKind === 'conflict') {
        row.conflict = true;
        row.item = update;
        row.badge = { status: 'failed', label: 'conflito' };
      } else {
        row.entry = localEntryFromUpdate(update, entry);
        row.item = update;
        row.badge = { status: update.status, label: offlineStatusLabel[update.status] };
      }
    }
    if (deletion) {
      // A remoção ainda aguardando/enviando não esconde a linha: ela continua no lugar com o
      // selo do estado (é para isso que serve o estado da fila). Confirmada, sai da fila e a
      // tela mostra o espaço inerte "Removido". Só a que falhou volta a ser ação nas Pendências.
      row.item = deletion;
      row.conflict = deletion.errorKind === 'conflict';
      row.badge = row.conflict ? { status: 'failed', label: 'conflito' } : { status: deletion.status, label: offlineStatusLabel[deletion.status] };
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
  if (item.op === 'create') return item.payload.description;
  if (item.op === 'update') return `Alteração: ${item.payload.description}`;
  return `Remover: ${item.summary.description}`;
}

export function pendingSubtitle(item: OfflineItem, formatMoney: (amount: number) => string): string {
  if (item.op === 'create') {
    return `${resourceLabel(item.resource)} · ${formatMoney(item.payload.amount)} · ${item.payload.transactionDate}`;
  }
  if (item.op === 'update') {
    return `Nova versão · ${formatMoney(item.payload.amount)} · ${item.payload.transactionDate}`;
  }
  return `Remoção de ${resourceLabel(item.resource).toLowerCase()} · ${formatMoney(item.summary.amount)} · ${item.summary.transactionDate}`;
}

export function isConflictItem(item: OfflineItem): item is (OfflineUpdateItem | OfflineDeleteItem) & { conflict: OfflineConflict } {
  return item.op !== 'create' && item.errorKind === 'conflict' && Boolean(item.conflict);
}
