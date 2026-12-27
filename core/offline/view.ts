import { isExpense, type Expense, type Income } from '@/core/api/finance-api';
import { isoDateToBr } from '@/core/finance/date-input';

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
 * mês selecionado) menos os que têm remoção aguardando ou em envio (a remoção discreta já tirou
 * a linha da lista; ela só volta se a fila falhar), mais as criações ainda locais daquele mês,
 * com o estado de sincronização. Uma edição ainda não enviada aparece com o conteúdo novo e o
 * selo; uma edição com conflito mostra o que está no servidor e sinaliza o conflito.
 * As remoções `pending`/`sending` já não desenham a linha do servidor. A que falhou sem conflito
 * (o servidor recusou ou a resposta se perdeu) volta à lista com o selo "não sincronizou"; a que
 * está em conflito (409) mantém a linha com o selo "conflito".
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
    // Remoção na fila (aguardando/enviando): a linha saiu da lista e vive só em Pendências.
    if (deletion && deletion.status !== 'failed') continue;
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
      // Só a remoção que falhou volta a aparecer: em conflito (409) mantém a linha do servidor
      // marcada, sem conflito (servidor recusou ou sem resposta) volta com o selo "não sincronizou".
      row.item = deletion;
      row.conflict = deletion.errorKind === 'conflict';
      row.badge = row.conflict ? { status: 'failed', label: 'conflito' } : { status: 'failed', label: 'não sincronizou' };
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

// UX-004: o cartão de Pendências mostrava a data em bruto do payload («2026-12-25») ao lado da
// lista do mês, que já usa «25/12/2026». Uma só grafia na mesma tela: `isoDateToBr` nos três casos.
export function pendingSubtitle(item: OfflineItem, formatMoney: (amount: number) => string): string {
  if (item.op === 'create') {
    return `${resourceLabel(item.resource)} · ${formatMoney(item.payload.amount)} · ${isoDateToBr(item.payload.transactionDate)}`;
  }
  if (item.op === 'update') {
    return `Nova versão · ${formatMoney(item.payload.amount)} · ${isoDateToBr(item.payload.transactionDate)}`;
  }
  return `Remoção de ${resourceLabel(item.resource).toLowerCase()} · ${formatMoney(item.summary.amount)} · ${isoDateToBr(item.summary.transactionDate)}`;
}

export function isConflictItem(item: OfflineItem): item is (OfflineUpdateItem | OfflineDeleteItem) & { conflict: OfflineConflict } {
  return item.op !== 'create' && item.errorKind === 'conflict' && Boolean(item.conflict);
}

/**
 * U6-3t — frase única no topo do cartão de Pendências, para o conjunto que ele desenha. Só promete
 * envio quando os itens ainda vão seguir sozinhos (em curso, na fila ou à espera da próxima
 * tentativa automática). Um item `failed` (não sincronizou ou em conflito) já não é reenviado sem
 * a pessoa decidir: a frase passa a dizer, de forma neutra, que não foi possível enviar, sem
 * repetir o motivo que a linha já mostra nem prometer envio. O motivo e as acções (Tentar de novo,
 * Descartar, Resolver conflito) estão na própria linha, visíveis no mesmo instante.
 */
export function pendingCardSubtitle(items: OfflineItem[], offline: boolean): string {
  const failed = items.filter(item => item.status === 'failed').length;
  if (failed > 0) return failed === 1 ? 'Não foi possível enviar 1 lançamento.' : `Não foi possível enviar ${failed} lançamentos.`;
  if (offline) return 'Sem conexão com o servidor. Estes lançamentos estão guardados neste aparelho e serão enviados quando a rede voltar.';
  return 'Estes lançamentos serão enviados ao servidor em instantes.';
}
