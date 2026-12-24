import {
  emptyQueue,
  type OfflineConflict,
  type OfflineCreateItem,
  type OfflineCreatePayload,
  type OfflineDeleteItem,
  type OfflineFailureKind,
  type OfflineItem,
  type OfflineQueue,
  type OfflineResource,
  type OfflineSummary,
  type OfflineSyncStatus,
  type OfflineUpdateItem,
} from './types';

export type ItemPatch = {
  status?: OfflineSyncStatus;
  attempts?: number;
  error?: string;
  errorKind?: OfflineFailureKind;
  nextAttemptAt?: string;
  conflict?: OfflineConflict;
  expectedUpdatedAt?: string;
  payload?: OfflineCreatePayload;
  createdAt?: string;
};

const STATUSES: OfflineSyncStatus[] = ['pending', 'sending', 'failed'];
const RESOURCES: OfflineResource[] = ['expense', 'income'];
const FAILURE_KINDS: OfflineFailureKind[] = ['retryable', 'terminal', 'conflict'];

const PATCH_KEYS = ['status', 'attempts', 'error', 'errorKind', 'nextAttemptAt', 'conflict', 'expectedUpdatedAt', 'payload', 'createdAt'] as const;

function applyPatch(item: OfflineItem, patch: ItemPatch): OfflineItem {
  const next: Record<string, unknown> = { ...item };
  for (const key of PATCH_KEYS) {
    if (!(key in patch)) continue;
    if (patch[key] === undefined) delete next[key];
    else next[key] = patch[key];
  }
  return next as unknown as OfflineItem;
}

export function addCreate(
  queue: OfflineQueue,
  input: { id: string; resource: OfflineResource; payload: OfflineCreatePayload; idempotencyKey: string; createdAt: string },
): OfflineQueue {
  if (queue.items.some(item => item.id === input.id)) return queue;
  const item: OfflineCreateItem = {
    op: 'create',
    id: input.id,
    resource: input.resource,
    payload: input.payload,
    idempotencyKey: input.idempotencyKey,
    status: 'pending',
    attempts: 0,
    createdAt: input.createdAt,
  };
  return { ...queue, items: [...queue.items, item] };
}

/** Fusão: um lançamento criado offline e removido antes de sincronizar não é enviado. */
export function cancelPendingCreate(queue: OfflineQueue, localId: string): OfflineQueue {
  const items = queue.items.filter(item => !(item.op === 'create' && item.id === localId));
  if (items.length === queue.items.length) return queue;
  return { ...queue, items };
}

export function findDelete(queue: OfflineQueue, serverId: string): OfflineDeleteItem | undefined {
  return queue.items.find((item): item is OfflineDeleteItem => item.op === 'delete' && item.serverId === serverId);
}

/**
 * Enfileira a remoção de um lançamento que existe no servidor. Toque duplo no mesmo item não
 * cria outra operação; se a anterior falhou (definitiva), ela não é reaberta por outro toque.
 * Uma edição ainda não enviada do mesmo lançamento é descartada: a remoção parte da versão do servidor.
 */
export function addDelete(
  queue: OfflineQueue,
  input: { id: string; resource: OfflineResource; serverId: string; expectedUpdatedAt?: string; summary: OfflineSummary; createdAt: string },
): OfflineQueue {
  if (findDelete(queue, input.serverId)) return queue;
  const withoutPendingUpdate = withoutUpdate(queue, input.serverId);
  const item: OfflineDeleteItem = {
    op: 'delete',
    id: input.id,
    resource: input.resource,
    serverId: input.serverId,
    expectedUpdatedAt: input.expectedUpdatedAt,
    summary: input.summary,
    status: 'pending',
    attempts: 0,
    createdAt: input.createdAt,
  };
  return { ...withoutPendingUpdate, items: [...withoutPendingUpdate.items, item] };
}

export function findUpdate(queue: OfflineQueue, serverId: string): OfflineUpdateItem | undefined {
  return queue.items.find((item): item is OfflineUpdateItem => item.op === 'update' && item.serverId === serverId);
}

/** Tira da fila a edição pendente/falha do lançamento (nunca a que está em envio agora). */
export function withoutUpdate(queue: OfflineQueue, serverId: string): OfflineQueue {
  const items = queue.items.filter(item => !(item.op === 'update' && item.serverId === serverId && item.status !== 'sending'));
  if (items.length === queue.items.length) return queue;
  return { ...queue, items };
}

/**
 * Enfileira a edição de um lançamento que existe no servidor, guardando o updatedAt conhecido
 * para o servidor recusar se outro aparelho mudou antes. Editar de novo o mesmo lançamento
 * substitui o conteúdo da edição ainda pendente e mantém a versão original como referência.
 */
export function addUpdate(
  queue: OfflineQueue,
  input: { id: string; resource: OfflineResource; serverId: string; expectedUpdatedAt?: string; payload: OfflineCreatePayload; createdAt: string },
): OfflineQueue {
  const existing = findUpdate(queue, input.serverId);
  if (existing) {
    if (existing.status === 'sending') return queue;
    return patchItem(queue, existing.id, {
      payload: input.payload,
      status: 'pending',
      attempts: 0,
      createdAt: input.createdAt,
      error: undefined,
      errorKind: undefined,
      nextAttemptAt: undefined,
      conflict: undefined,
    });
  }
  const item: OfflineUpdateItem = {
    op: 'update',
    id: input.id,
    resource: input.resource,
    serverId: input.serverId,
    ...(input.expectedUpdatedAt ? { expectedUpdatedAt: input.expectedUpdatedAt } : {}),
    payload: input.payload,
    status: 'pending',
    attempts: 0,
    createdAt: input.createdAt,
  };
  return { ...queue, items: [...queue.items, item] };
}

/** Guarda o novo conteúdo de uma edição já enfileirada (mesma versão de referência). */
export function setUpdatePayload(queue: OfflineQueue, id: string, payload: OfflineCreatePayload): OfflineQueue {
  const items = queue.items.map(item => (item.op === 'update' && item.id === id ? { ...item, payload } : item));
  return { ...queue, items };
}

/** Edita um lançamento que só existe no celular: nada vai para o servidor, o envio já leva o novo conteúdo. */
export function editLocalCreate(queue: OfflineQueue, localId: string, payload: OfflineCreatePayload): OfflineQueue {
  const items = queue.items.map(item => {
    if (item.op !== 'create' || item.id !== localId) return item;
    if (item.status === 'failed') {
      // O conteúdo mudou: volta para a fila como nova tentativa, com a mesma chave de envio.
      return applyPatch({ ...item, payload }, { status: 'pending', attempts: 0, error: undefined, errorKind: undefined, nextAttemptAt: undefined });
    }
    return { ...item, payload };
  });
  return { ...queue, items };
}

export function findItem(queue: OfflineQueue, id: string): OfflineItem | undefined {
  return queue.items.find(item => item.id === id);
}

export function patchItem(queue: OfflineQueue, id: string, patch: ItemPatch): OfflineQueue {
  let changed = false;
  const items = queue.items.map(item => {
    if (item.id !== id) return item;
    changed = true;
    return applyPatch(item, patch);
  });
  return changed ? { ...queue, items } : queue;
}

export function removeItem(queue: OfflineQueue, id: string): OfflineQueue {
  const items = queue.items.filter(item => item.id !== id);
  if (items.length === queue.items.length) return queue;
  return { ...queue, items };
}

/** "Tentar de novo": volta para a fila como nova rodada, sem espera. `includeConflicts` também reabre conflitos. */
export function resetFailed(queue: OfflineQueue, id: string, includeConflicts = false): OfflineQueue {
  const item = findItem(queue, id);
  if (!item || item.status !== 'failed') return queue;
  if (item.errorKind === 'conflict' && !includeConflicts) return queue;
  return patchItem(queue, id, { status: 'pending', attempts: 0, error: undefined, errorKind: undefined, nextAttemptAt: undefined });
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Chave no formato UUID canônico (o que o finance-service aceita no cabeçalho Idempotency-Key). */
export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

function fallbackUuid(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const random = (Math.random() * 16) | 0;
    const value = char === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

/** UUID v4: crypto.randomUUID quando existe, senão o gerador com Math.random (mesmo formato). */
export function createUuid(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return cryptoApi?.randomUUID ? cryptoApi.randomUUID() : fallbackUuid();
}

/** Normaliza o que veio do disco: nada pode ficar preso em "enviando" depois de um reinício. */
export function normalizeLoadedQueue(queue: OfflineQueue): OfflineQueue {
  const items = queue.items.map(item => (item.status === 'sending' ? applyPatch(item, { status: 'pending' }) : item));
  return { ...queue, items };
}

/**
 * Item legado com Idempotency-Key fora do formato UUID (gerador antigo do provedor): o
 * finance-service recusa o cabeçalho antes de criar qualquer coisa, então essa chave nunca criou
 * um lançamento e pode ser trocada por uma UUID sem risco de duplicar. Chaves UUID válidas ficam
 * intactas (podem ter criado; repetir com a mesma chave é replay idempotente, não duplica). Se o
 * item já tinha falhado com a chave antiga, volta a ser tentado sozinho com a nova.
 */
export function migrateLegacyCreateKeys(queue: OfflineQueue): { queue: OfflineQueue; changed: boolean } {
  let changed = false;
  const items = queue.items.map(item => {
    if (item.op !== 'create' || isUuid(item.idempotencyKey)) return item;
    changed = true;
    const migrated = { ...item, idempotencyKey: createUuid() };
    return item.status === 'failed'
      ? applyPatch(migrated, { status: 'pending', attempts: 0, error: undefined, errorKind: undefined, nextAttemptAt: undefined })
      : migrated;
  });
  return changed ? { queue: { ...queue, items }, changed } : { queue, changed };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function isValidPayload(payload: unknown): payload is OfflineCreatePayload {
  if (!isRecord(payload)) return false;
  if (typeof payload.description !== 'string' || !payload.description) return false;
  if (typeof payload.amount !== 'number' || !Number.isFinite(payload.amount) || payload.amount <= 0) return false;
  if (typeof payload.transactionDate !== 'string') return false;
  if (payload.category !== undefined && typeof payload.category !== 'string') return false;
  return true;
}

function isValidSnapshot(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (typeof value.description !== 'string' || typeof value.amount !== 'number' || typeof value.transactionDate !== 'string') return false;
  if (value.category !== undefined && typeof value.category !== 'string') return false;
  return true;
}

function isValidConflict(value: unknown): value is OfflineConflict {
  if (!isRecord(value)) return false;
  return typeof value.itemId === 'string'
    && isValidSnapshot(value.local)
    && isValidSnapshot(value.server);
}

function isValidItem(value: unknown): value is OfflineItem {
  if (!isRecord(value)) return false;
  if (typeof value.id !== 'string' || !value.id) return false;
  if (!RESOURCES.includes(value.resource as OfflineResource)) return false;
  if (!STATUSES.includes(value.status as OfflineSyncStatus)) return false;
  if (typeof value.attempts !== 'number' || !Number.isFinite(value.attempts)) return false;
  if (typeof value.createdAt !== 'string') return false;
  if (!optionalString(value.error) || !optionalString(value.nextAttemptAt)) return false;
  if (value.errorKind !== undefined && !FAILURE_KINDS.includes(value.errorKind as OfflineFailureKind)) return false;
  if (value.conflict !== undefined && !isValidConflict(value.conflict)) return false;
  if (value.op === 'create') {
    if (typeof value.idempotencyKey !== 'string' || !value.idempotencyKey) return false;
    return isValidPayload(value.payload);
  }
  if (value.op === 'delete') {
    if (typeof value.serverId !== 'string' || !value.serverId) return false;
    if (!optionalString(value.expectedUpdatedAt)) return false;
    const summary = value.summary;
    if (!isRecord(summary)) return false;
    if (typeof summary.description !== 'string' || typeof summary.amount !== 'number' || typeof summary.transactionDate !== 'string') return false;
    return true;
  }
  if (value.op === 'update') {
    if (typeof value.serverId !== 'string' || !value.serverId) return false;
    if (typeof value.expectedUpdatedAt !== 'string' || !value.expectedUpdatedAt) return false;
    return isValidPayload(value.payload);
  }
  return false;
}

export function parseQueue(raw: string | null | undefined): OfflineQueue {
  if (!raw) return emptyQueue();
  try {
    const data: unknown = JSON.parse(raw);
    if (!isRecord(data) || data.version !== 1 || !Array.isArray(data.items)) return emptyQueue();
    const items = data.items.filter(isValidItem).map(item => ({ ...item }));
    return normalizeLoadedQueue({ version: 1, items });
  } catch {
    return emptyQueue();
  }
}
