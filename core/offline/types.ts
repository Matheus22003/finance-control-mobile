export type OfflineResource = 'expense' | 'income';

export type OfflineCreatePayload = {
  description: string;
  amount: number;
  transactionDate: string;
  category?: string;
};

export type OfflineSyncStatus = 'pending' | 'sending' | 'failed';

export type OfflineFailureKind = 'retryable' | 'terminal' | 'conflict';

export type OfflineSummary = {
  description: string;
  amount: number;
  transactionDate: string;
};

type QueueItemBase = {
  id: string;
  resource: OfflineResource;
  status: OfflineSyncStatus;
  /** Total de falhas temporárias acumuladas nesta rodada de tentativas. */
  attempts: number;
  createdAt: string;
  error?: string;
  errorKind?: OfflineFailureKind;
  /** Próxima tentativa automática (ISO). Só existe enquanto o item é "pending" com espera em andamento. */
  nextAttemptAt?: string;
  /** Preenchido quando o servidor recusou com 409 STALE_VERSION: o que comparar na tela de conflito. */
  conflict?: OfflineConflict;
};

export type OfflineCreateItem = QueueItemBase & {
  op: 'create';
  payload: OfflineCreatePayload;
  idempotencyKey: string;
};

export type OfflineDeleteItem = QueueItemBase & {
  op: 'delete';
  serverId: string;
  expectedUpdatedAt?: string;
  summary: OfflineSummary;
};

export type OfflineUpdateItem = QueueItemBase & {
  op: 'update';
  serverId: string;
  /** Versão do servidor que o celular tinha quando a edição foi feita (vai em X-Expected-Updated-At). */
  expectedUpdatedAt?: string;
  payload: OfflineCreatePayload;
};

export type OfflineItem = OfflineCreateItem | OfflineDeleteItem | OfflineUpdateItem;

export type OfflineQueue = {
  version: 1;
  items: OfflineItem[];
};

export function emptyQueue(): OfflineQueue {
  return { version: 1, items: [] };
}

/** O que a tela de conflito mostra do lado do celular e do lado do servidor. */
export type EditableSnapshot = {
  description: string;
  amount: number;
  transactionDate: string;
  category?: string;
};

export type OfflineConflict = {
  itemId: string;
  /** Estado que o celular tentou salvar. */
  local: EditableSnapshot;
  /** Estado atual no servidor, recebido no corpo do 409 STALE_VERSION. */
  server: EditableSnapshot;
  serverUpdatedAt?: string;
};

export type ConflictChoice =
  | { type: 'use-local' }
  | { type: 'use-server' }
  | { type: 'keep-both'; description?: string };

