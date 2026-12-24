export type OfflineResource = 'expense' | 'income';

export type OfflineCreatePayload = {
  description: string;
  amount: number;
  transactionDate: string;
  category?: string;
};

export type OfflineSyncStatus = 'pending' | 'sending' | 'failed';

export type OfflineFailureKind = 'retryable' | 'terminal';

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

export type OfflineItem = OfflineCreateItem | OfflineDeleteItem;

export type OfflineQueue = {
  version: 1;
  items: OfflineItem[];
};

export function emptyQueue(): OfflineQueue {
  return { version: 1, items: [] };
}
