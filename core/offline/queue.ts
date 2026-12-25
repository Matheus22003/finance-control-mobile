import { randomUUID as secureUuid } from 'expo-crypto';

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
  /** Troca da chave legada por UUID no momento do envio (só itens `create`). */
  idempotencyKey?: string;
};

const STATUSES: OfflineSyncStatus[] = ['pending', 'sending', 'failed'];
const RESOURCES: OfflineResource[] = ['expense', 'income'];
const FAILURE_KINDS: OfflineFailureKind[] = ['retryable', 'terminal', 'conflict'];

const PATCH_KEYS = ['status', 'attempts', 'error', 'errorKind', 'nextAttemptAt', 'conflict', 'expectedUpdatedAt', 'payload', 'createdAt', 'idempotencyKey'] as const;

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

/**
 * UUID v4 forte para ids locais e para o Idempotency-Key: usa o gerador nativo do `expo-crypto`
 * (mesma dependência que o `secure-session` já usa). Sem queda silenciosa para `Math.random`.
 */
export function createUuid(): string {
  return secureUuid();
}

/**
 * Normaliza o que veio do disco: nada pode ficar preso em "enviando" depois de um reinício, e
 * nunca pode haver duas operações vivas do mesmo tipo para o mesmo lançamento do servidor. A fila
 * em memória já nasce única (`addDelete`/`addUpdate` recusam repetição), mas um arquivo gravado por
 * uma versão anterior pode trazer duplicados; sem esta consolidação a duplicata sobrevive para
 * sempre e o cartão de Pendências mostra a mesma remoção duas vezes (o contador soma as duas).
 *
 * Fica a operação mais avançada de cada par (op, serverId): pendente > falha (o "enviando" já foi
 * rebaixado a pendente antes de consolidar); entre duas falhas, a que guarda o conflito (é a que a
 * tela precisa para resolver). O sobrevivente nunca perde a trava otimista: se só o descartado
 * trazia `expectedUpdatedAt`, o valor passa para ele (sem isso, o próximo DELETE sairia
 * incondicional e poderia apagar algo que mudou em outro aparelho).
 */
type ServerItem = OfflineDeleteItem | OfflineUpdateItem;

// `sending` nunca chega ao rank: `normalizeLoadedQueue` o rebaixa a `pending` antes de consolidar.
const STATUS_RANK: Record<'pending' | 'failed', number> = { pending: 2, failed: 1 };
const rank = (status: OfflineSyncStatus) => (status === 'pending' ? STATUS_RANK.pending : STATUS_RANK.failed);

function winner(current: ServerItem, candidate: ServerItem): ServerItem {
  const byStatus = rank(candidate.status) - rank(current.status);
  const chosen = byStatus !== 0
    ? (byStatus > 0 ? candidate : current)
    : (() => {
      const currentConflict = Boolean(current.conflict);
      const candidateConflict = Boolean(candidate.conflict);
      if (currentConflict !== candidateConflict) return candidateConflict ? candidate : current;
      return Date.parse(candidate.createdAt) >= Date.parse(current.createdAt) ? candidate : current;
    })();
  if (chosen.expectedUpdatedAt !== undefined) return chosen;
  const discarded = chosen === current ? candidate : current;
  return discarded.expectedUpdatedAt === undefined ? chosen : { ...chosen, expectedUpdatedAt: discarded.expectedUpdatedAt };
}

export function normalizeLoadedQueue(queue: OfflineQueue): OfflineQueue {
  const revived = queue.items.map(item => (item.status === 'sending' ? applyPatch(item, { status: 'pending' }) : item));
  // Uma entrada por (op, serverId). Criações locais e itens cujo id já é único ficam intactos.
  const slots = new Map<string, number>();
  const items: OfflineItem[] = [];
  for (const item of revived) {
    if (item.op === 'create') {
      slots.set(`create:${item.id}`, items.length);
      items.push(item);
      continue;
    }
    const key = `${item.op}:${item.serverId}`;
    const at = slots.get(key);
    if (at === undefined) {
      slots.set(key, items.length);
      items.push(item);
      continue;
    }
    items[at] = winner(items[at] as ServerItem, item as ServerItem);
  }
  const changed = items.length !== queue.items.length || items.some((item, index) => item !== queue.items[index]);
  return changed ? { ...queue, items } : queue;
}

/**
 * Item legado com Idempotency-Key fora do formato UUID (gerador antigo do provedor): o
 * finance-service recusa o cabeçalho na conversão antes de criar qualquer coisa, então essa chave
 * nunca criou um lançamento e pode ser trocada por uma UUID sem risco de duplicar. Chaves UUID
 * válidas ficam intactas (podem ter criado; repetir com a mesma chave é replay idempotente, não
 * duplica). A troca acontece no momento do envio (`attempt`), persistida antes do POST: vale para
 * item pending, failed e para o "Tentar de novo".
 */
export function migrateLegacyCreateKey(item: OfflineCreateItem, newKey: () => string = createUuid): OfflineCreateItem | null {
  if (isUuid(item.idempotencyKey)) return null;
  return { ...item, idempotencyKey: newKey() };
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
