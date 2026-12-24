import { ApiError } from '@/core/api/request';

import * as Q from './queue';
import {
  emptyQueue,
  type OfflineCreateItem,
  type OfflineCreatePayload,
  type OfflineItem,
  type OfflineQueue,
  type OfflineResource,
  type OfflineSummary,
} from './types';

export type OfflineStorage = {
  load(userId: string): Promise<OfflineQueue>;
  save(userId: string, queue: OfflineQueue): Promise<void>;
};

export type OfflineApi = {
  createExpense: (token: string, payload: OfflineCreatePayload, idempotencyKey: string) => Promise<unknown>;
  createIncome: (token: string, payload: OfflineCreatePayload, idempotencyKey: string) => Promise<unknown>;
  deleteExpense: (token: string, id: string, expectedUpdatedAt?: string) => Promise<unknown>;
  deleteIncome: (token: string, id: string, expectedUpdatedAt?: string) => Promise<unknown>;
};

export type OfflineControllerDeps = {
  storage: OfflineStorage;
  api: OfflineApi;
  authorizedRequest: <T>(operation: (token: string) => Promise<T>) => Promise<T>;
  checkOnline: () => Promise<boolean>;
  onQueueChanged?: (snapshot: OfflineSnapshot) => void;
  onSynced?: () => void;
  newId?: () => string;
  now?: () => number;
  /** Esperas crescentes entre retentativas. Padrão: 2 s, 8 s, 30 s. */
  backoffMs?: number[];
  /** Retentativas automáticas por item antes de marcar "não sincronizou". Padrão: 3. */
  maxRetries?: number;
};

export type OfflineSnapshot = { userId: string | null; items: OfflineItem[]; online: boolean };

export type RemoveResult = 'done' | 'failed' | 'queued' | 'cancelled';

export type SubmitResult = 'sent' | 'queued';

export class OfflineSubmitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OfflineSubmitError';
  }
}

export const LOCAL_PREFIX = 'local:';
export const DELETE_PREFIX = 'delete:';
export const DEFAULT_BACKOFF_MS = [2000, 8000, 30000];
export const DEFAULT_MAX_RETRIES = 3;

type Failure = { kind: 'auth' | 'retryable' | 'terminal'; message: string };
type AttemptOutcome = 'done' | 'failed' | 'gone' | 'auth' | 'retryable';

class AbandonedError extends Error {
  constructor() {
    super('Item pertencia a outra conta quando a sessão mudou.');
    this.name = 'AbandonedError';
  }
}

function describeFailure(error: unknown, op: OfflineItem['op']): Failure {
  if (!(error instanceof ApiError)) {
    return { kind: 'retryable', message: 'Sem conexão com o servidor.' };
  }
  if (error.status === 401) return { kind: 'auth', message: 'Sua sessão expirou. Entre novamente.' };
  if (error.status === 408) return { kind: 'retryable', message: 'O servidor demorou para responder.' };
  if (error.status === 429) return { kind: 'retryable', message: 'O servidor está ocupado. Tente novamente em instantes.' };
  if (error.status >= 500) return { kind: 'retryable', message: 'O servidor não respondeu corretamente. Tente novamente.' };
  if (error.status === 409 && error.code === 'IDEMPOTENCY_KEY_REUSED') {
    return { kind: 'terminal', message: 'Houve um conflito com outro envio. Descarte este item e crie-o de novo.' };
  }
  if (error.status === 409 && error.code === 'STALE_VERSION') {
    return {
      kind: 'terminal',
      message: op === 'delete'
        ? 'Este lançamento mudou em outro aparelho e não foi removido. Confira a lista e tente de novo.'
        : 'Este lançamento mudou em outro aparelho. Atualize a lista para ver a versão mais recente.',
    };
  }
  if (error.status === 400 || error.status === 422) {
    return {
      kind: 'terminal',
      message: op === 'delete'
        ? 'Não foi possível remover este lançamento: o servidor não aceitou o pedido. Atualize a lista e tente de novo.'
        : 'O servidor não aceitou este lançamento. Confira os dados e toque em Descartar.',
    };
  }
  return {
    kind: 'terminal',
    message: op === 'delete'
      ? 'O servidor recusou a remoção. O lançamento continua na sua lista; toque em Tentar de novo ou Descartar.'
      : 'O servidor recusou este lançamento. Toque em Tentar de novo ou Descartar.',
  };
}

function fallbackId(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const random = (Math.random() * 16) | 0;
    const value = char === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

export function createMemoryStorage(initial?: Record<string, OfflineQueue>): OfflineStorage & { data: Record<string, OfflineQueue>; writes: number } {
  const data: Record<string, OfflineQueue> = {};
  for (const [key, value] of Object.entries(initial ?? {})) data[key] = { version: 1, items: value.items.map(item => ({ ...item })) };
  return {
    data,
    writes: 0,
    async load(userId) {
      const stored = data[userId];
      return stored ? { version: 1, items: stored.items.map(item => ({ ...item })) } : emptyQueue();
    },
    async save(userId, queue) {
      data[userId] = { version: 1, items: queue.items.map(item => ({ ...item })) };
      this.writes += 1;
    },
  };
}

/**
 * Fila local por conta + motor de sincronização em série. Não depende de React nem de módulos
 * nativos: o provedor e os testes injetam armazenamento, API, relógio e verificação de rede.
 * Um item de cada vez; falha temporária agenda nova tentativa (mesma Idempotency-Key) com espera
 * crescente; 401 para a rodada e mantém o item pendente; 404 em remoção conta como já removido.
 */
export class OfflineController {
  private readonly deps: OfflineControllerDeps;
  private readonly queues = new Map<string, OfflineQueue>();
  private readonly loading = new Map<string, Promise<void>>();
  private readonly inFlight = new Set<string>();
  private activeUserId: string | null = null;
  private running: Promise<void> | null = null;
  private online = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private completedRounds = 0;

  constructor(deps: OfflineControllerDeps) {
    this.deps = deps;
  }

  get isOnline(): boolean {
    return this.online;
  }

  get activeUser(): string | null {
    return this.activeUserId;
  }

  itemsFor(userId: string): OfflineItem[] {
    return this.queues.get(userId)?.items ?? [];
  }

  items(): OfflineItem[] {
    return this.activeUserId ? this.itemsFor(this.activeUserId) : [];
  }

  hasPending(): boolean {
    return this.items().some(item => item.status === 'pending' || item.status === 'sending');
  }

  /** Troca a conta ativa. Cada conta tem a própria fila, carregada do próprio arquivo. */
  async setActiveUser(userId: string | null): Promise<void> {
    this.disposed = false;
    this.activeUserId = userId;
    this.clearTimer();
    if (!userId) {
      this.emit();
      return;
    }
    if (!this.queues.has(userId)) {
      this.emit();
      let pending = this.loading.get(userId);
      if (!pending) {
        pending = this.deps.storage.load(userId)
          .catch(() => emptyQueue())
          .then(loaded => { this.queues.set(userId, Q.normalizeLoadedQueue(loaded)); })
          .finally(() => { this.loading.delete(userId); });
        this.loading.set(userId, pending);
      }
      await pending;
    }
    if (this.activeUserId !== userId) return;
    this.emit();
    void this.syncNow();
  }

  /** Cria um lançamento na fila e tenta enviar na hora. Sem rede (ou se ainda não confirmou), fica pendente. */
  async submitCreate(input: { resource: OfflineResource; payload: OfflineCreatePayload }): Promise<SubmitResult> {
    const userId = this.requireUser();
    const id = `${LOCAL_PREFIX}${this.newId()}`;
    const idempotencyKey = this.newId();
    this.update(userId, queue => Q.addCreate(queue, { id, resource: input.resource, payload: input.payload, idempotencyKey, createdAt: new Date(this.now()).toISOString() }));
    await this.persist(userId);
    const before = this.completedRounds;
    await this.syncNow();
    let item = Q.findItem(this.queue(userId), id);
    if (item && item.status === 'pending' && !item.error && !item.nextAttemptAt && this.completedRounds === before) {
      // A rodada já em andamento terminou no instante em que este item entrou: começa outra só para ele.
      await this.syncNow();
      item = Q.findItem(this.queue(userId), id);
    }
    if (!item) return 'sent';
    if (item.status === 'failed') {
      this.update(userId, queue => Q.removeItem(queue, id));
      await this.persist(userId);
      throw new OfflineSubmitError(item.error ?? 'Não foi possível salvar.');
    }
    return 'queued';
  }

  /**
   * Remove um lançamento. Item ainda não sincronizado é cancelado localmente; item do servidor
   * entra na fila de remoção e é tentado na hora. Toque duplo no mesmo item não cria outra operação.
   */
  async removeEntry(input: { resource: OfflineResource; serverId: string; expectedUpdatedAt?: string; summary: OfflineSummary }): Promise<RemoveResult> {
    const userId = this.requireUser();
    const current = this.queue(userId);
    const local = Q.findItem(current, input.serverId);
    if (local && local.op === 'create') {
      // Enquanto o envio está acontecendo o item pode já ter chegado ao servidor: não dá para fundir.
      if (local.status === 'sending') return 'queued';
      this.update(userId, queue => Q.cancelPendingCreate(queue, input.serverId));
      await this.persist(userId);
      return 'cancelled';
    }
    const existing = Q.findDelete(current, input.serverId);
    if (existing && (existing.status === 'pending' || existing.status === 'sending')) return 'queued';
    const id = existing ? existing.id : `${DELETE_PREFIX}${this.newId()}`;
    if (existing) {
      this.update(userId, queue => Q.resetFailed(queue, id));
    } else {
      this.update(userId, queue => Q.addDelete(queue, {
        id,
        resource: input.resource,
        serverId: input.serverId,
        expectedUpdatedAt: input.expectedUpdatedAt,
        summary: input.summary,
        createdAt: new Date(this.now()).toISOString(),
      }));
    }
    await this.persist(userId);
    const before = this.completedRounds;
    await this.syncNow();
    let item = Q.findItem(this.queue(userId), id);
    if (item && item.status === 'pending' && !item.error && !item.nextAttemptAt && this.completedRounds === before) {
      await this.syncNow();
      item = Q.findItem(this.queue(userId), id);
    }
    if (!item) return 'done';
    return item.status === 'failed' ? 'failed' : 'queued';
  }

  /** Retry manual também vale para item que ainda está agendado esperando a próxima tentativa. */
  async retry(id: string): Promise<void> {
    const userId = this.requireUser();
    const item = Q.findItem(this.queue(userId), id);
    if (!item) return;
    if (item.status !== 'failed' && item.status !== 'pending') return;
    this.update(userId, queue => Q.patchItem(queue, id, { status: 'pending', attempts: 0, error: undefined, errorKind: undefined, nextAttemptAt: undefined }));
    await this.persist(userId);
    await this.syncNow();
  }

  /** "Descartar": remove o item da fila sem enviar nada. */
  async discard(id: string): Promise<void> {
    const userId = this.requireUser();
    this.update(userId, queue => Q.removeItem(queue, id));
    await this.persist(userId);
  }

  /** Sincroniza em série, um item por vez. Chamadas simultâneas compartilham a mesma rodada. */
  syncNow(): Promise<void> {
    this.disposed = false;
    if (this.running) return this.running;
    const runUser = this.activeUserId;
    this.running = this.runLoop().finally(() => {
      this.running = null;
      this.completedRounds += 1;
      // Rodada da conta anterior terminou depois da troca: começa a rodada da conta atual.
      if (!this.disposed && this.activeUserId && this.activeUserId !== runUser) void this.syncNow();
    });
    return this.running;
  }

  /** Libera o temporizador pendente (desmontagem do provedor). */
  dispose(): void {
    this.disposed = true;
    this.clearTimer();
  }

  private async runLoop(): Promise<void> {
    this.clearTimer();
    const userId = this.activeUserId;
    if (!userId) return;
    const wasOnline = this.online;
    const online = await this.deps.checkOnline();
    if (online && !wasOnline) {
      // A rede voltou: quem estava esperando a próxima tentativa recomeça a contagem agora.
      this.update(userId, queue => queue.items.reduce(
        (next, entry) => (entry.status === 'pending' && entry.nextAttemptAt
          ? Q.patchItem(next, entry.id, { nextAttemptAt: undefined, attempts: 0, error: undefined, errorKind: undefined })
          : next),
        queue,
      ));
    }
    this.setOnline(online);
    if (!online) return;
    for (;;) {
      if (this.disposed || this.activeUserId !== userId) return;
      const now = this.now();
      const queue = this.queue(userId);
      const due = queue.items.find(item => item.status === 'pending' && (!item.nextAttemptAt || Date.parse(item.nextAttemptAt) <= now));
      if (due) {
        const outcome = await this.attempt(userId, due.id);
        if (outcome === 'auth') return;
        continue;
      }
      this.scheduleNext(userId, now);
      return;
    }
  }

  private scheduleNext(userId: string, now: number): void {
    const waiting = this.queue(userId).items
      .filter(item => item.status === 'pending' && item.nextAttemptAt)
      .map(item => Date.parse(item.nextAttemptAt!))
      .filter(time => Number.isFinite(time));
    if (!waiting.length) return;
    const delay = Math.max(0, Math.min(...waiting) - now);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.syncNow();
    }, delay);
    const maybeUnref = this.timer as unknown as { unref?: () => void };
    maybeUnref?.unref?.();
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private async attempt(userId: string, id: string): Promise<AttemptOutcome> {
    const backoff = this.deps.backoffMs ?? DEFAULT_BACKOFF_MS;
    const maxRetries = this.deps.maxRetries ?? DEFAULT_MAX_RETRIES;
    const item = Q.findItem(this.queue(userId), id);
    if (!item || item.status !== 'pending' || this.inFlight.has(id) || this.activeUserId !== userId) return 'gone';
    this.inFlight.add(id);
    this.update(userId, queue => Q.patchItem(queue, id, { status: 'sending', error: undefined, errorKind: undefined, nextAttemptAt: undefined }));
    await this.persist(userId);
    let outcome: AttemptOutcome;
    try {
      await this.deps.authorizedRequest(token => {
        if (this.disposed || this.activeUserId !== userId) throw new AbandonedError();
        return this.send(token, item);
      });
      this.update(userId, queue => Q.removeItem(queue, id));
      outcome = 'done';
    } catch (error) {
      if (error instanceof AbandonedError) {
        // A conta mudou no meio do envio: o item volta para a fila original sem contar falha.
        this.update(userId, queue => Q.patchItem(queue, id, { status: 'pending', error: undefined, errorKind: undefined, nextAttemptAt: undefined }));
        outcome = 'gone';
      } else if (item.op === 'delete' && error instanceof ApiError && error.status === 404) {
        // Apagado em outro aparelho conta como já removido.
        this.update(userId, queue => Q.removeItem(queue, id));
        outcome = 'done';
      } else {
        const failure = describeFailure(error, item.op);
        const current = Q.findItem(this.queue(userId), id);
        const priorFailures = current?.attempts ?? 0;
        if (failure.kind === 'auth') {
          this.update(userId, queue2 => Q.patchItem(queue2, id, { status: 'pending', attempts: priorFailures, error: failure.message }));
          outcome = 'auth';
        } else if (failure.kind === 'retryable') {
          const failures = priorFailures + 1;
          if (failures > maxRetries) {
            this.update(userId, queue2 => Q.patchItem(queue2, id, { status: 'failed', attempts: failures, error: failure.message, errorKind: 'retryable' }));
            outcome = 'failed';
          } else {
            const delay = backoff[Math.min(failures - 1, backoff.length - 1)]!;
            this.update(userId, queue2 => Q.patchItem(queue2, id, {
              status: 'pending',
              attempts: failures,
              error: failure.message,
              errorKind: 'retryable',
              nextAttemptAt: new Date(this.now() + delay).toISOString(),
            }));
            outcome = 'retryable';
          }
        } else {
          this.update(userId, queue2 => Q.patchItem(queue2, id, { status: 'failed', attempts: priorFailures + 1, error: failure.message, errorKind: 'terminal' }));
          outcome = 'failed';
        }
      }
    } finally {
      this.inFlight.delete(id);
    }
    await this.persist(userId);
    if (outcome === 'done') this.deps.onSynced?.();
    return outcome;
  }

  private send(token: string, item: OfflineItem): Promise<unknown> {
    const { api } = this.deps;
    if (item.op === 'create') {
      return item.resource === 'expense'
        ? api.createExpense(token, item.payload, item.idempotencyKey)
        : api.createIncome(token, item.payload, item.idempotencyKey);
    }
    return item.resource === 'expense'
      ? api.deleteExpense(token, item.serverId, item.expectedUpdatedAt)
      : api.deleteIncome(token, item.serverId, item.expectedUpdatedAt);
  }

  private queue(userId: string): OfflineQueue {
    return this.queues.get(userId) ?? emptyQueue();
  }

  private update(userId: string, change: (queue: OfflineQueue) => OfflineQueue): void {
    this.queues.set(userId, change(this.queue(userId)));
    if (this.activeUserId === userId) this.emit();
  }

  private async persist(userId: string): Promise<void> {
    try {
      await this.deps.storage.save(userId, this.queue(userId));
    } catch {
      // Falha de disco não pode derrubar a fila em memória nem a tela.
    }
  }

  private setOnline(online: boolean): void {
    this.online = online;
    this.emit();
  }

  private emit(): void {
    this.deps.onQueueChanged?.({ userId: this.activeUserId, items: this.items(), online: this.online });
  }

  private requireUser(): string {
    if (!this.activeUserId) throw new OfflineSubmitError('Sua sessão expirou. Entre novamente.');
    return this.activeUserId;
  }

  private newId(): string {
    if (this.deps.newId) return this.deps.newId();
    const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    return cryptoApi?.randomUUID ? cryptoApi.randomUUID() : fallbackId();
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }
}

/** Converte uma criação ainda local no formato de lançamento exibido na lista. */
export function toLocalEntry(item: OfflineCreateItem): { id: string; description: string; amount: number; transactionDate: string; category?: string } {
  const entry: { id: string; description: string; amount: number; transactionDate: string; category?: string } = {
    id: item.id,
    description: item.payload.description,
    amount: item.payload.amount,
    transactionDate: item.payload.transactionDate,
  };
  if (item.resource === 'expense') entry.category = item.payload.category ?? 'OTHER';
  return entry;
}
