import { ApiError, OfflineReadError } from '@/core/api/request';

import * as Q from './queue';
import {
  emptyQueue,
  type ConflictChoice,
  type EditableSnapshot,
  type OfflineConflict,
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
  updateExpense: (token: string, id: string, payload: OfflineCreatePayload, expectedUpdatedAt?: string) => Promise<unknown>;
  updateIncome: (token: string, id: string, payload: OfflineCreatePayload, expectedUpdatedAt?: string) => Promise<unknown>;
  /**
   * Reconsulta o servidor depois de uma remoção cuja resposta se perdeu: true somente quando o
   * lançamento já não existe lá (404). Outra resposta ou falha significa "não confirmado".
   */
  confirmDeleteGone?: (token: string, resource: OfflineResource, serverId: string) => Promise<boolean>;
};

export type OfflineControllerDeps = {
  storage: OfflineStorage;
  api: OfflineApi;
  authorizedRequest: <T>(operation: (token: string) => Promise<T>) => Promise<T>;
  checkOnline: () => Promise<boolean>;
  onQueueChanged?: (snapshot: OfflineSnapshot) => void;
  onSynced?: () => void;
  /** Gerador do Idempotency-Key (UUID). Padrão: crypto.randomUUID com fallback UUID v4. */
  newUuid?: () => string;
  newId?: () => string;
  now?: () => number;
  /** Esperas crescentes entre retentativas. Padrão: 2 s, 8 s, 30 s. */
  backoffMs?: number[];
  /** Retentativas automáticas por item antes de marcar "não sincronizou". Padrão: 3. */
  maxRetries?: number;
};

export type OfflineSnapshot = { userId: string | null; items: OfflineItem[]; online: boolean; checked?: boolean };

export type RemoveResult = 'done' | 'failed' | 'queued' | 'cancelled';

export type SubmitResult = 'sent' | 'queued';

export type UpdateResult =
  | { status: 'sent' }
  | { status: 'queued' }
  | { status: 'conflict'; itemId: string; conflict: OfflineConflict };

export type ConflictResult = 'sent' | 'queued' | 'failed' | 'discarded';

export class OfflineSubmitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OfflineSubmitError';
  }
}

export const LOCAL_PREFIX = 'local:';
export const DELETE_PREFIX = 'delete:';
export const UPDATE_PREFIX = 'update:';
export const DEFAULT_BACKOFF_MS = [2000, 8000, 30000];
export const DEFAULT_MAX_RETRIES = 3;

export const CONFLICT_MESSAGE = 'Este lançamento mudou em outro aparelho. Escolha qual versão manter.';
/**
 * DELETE sem resposta (rede caída no meio, tempo esgotado ou servidor sem resposta): o servidor
 * pode ter apagado ou não. A mensagem não afirma que o lançamento continua na lista; a fila
 * reconsulta o servidor e, se o item já não existir, a remoção é dada como confirmada.
 */
export const UNCONFIRMED_DELETE_MESSAGE = 'Não foi possível confirmar se o lançamento foi removido. Verifique a sua conexão: assim que o servidor responder, a lista é atualizada sozinha.';

/** Resposta 404 da reconsulta por id: o lançamento já não existe no servidor. */
export function isResourceGone(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

/** Lê o estado atual que o servidor manda no corpo do 409 STALE_VERSION. */
function readServerSnapshot(problem: Record<string, unknown> | null): { snapshot: EditableSnapshot; updatedAt?: string } | null {
  const current = problem?.current;
  if (!current || typeof current !== 'object' || Array.isArray(current)) return null;
  const raw = current as Record<string, unknown>;
  if (typeof raw.description !== 'string' || typeof raw.transactionDate !== 'string') return null;
  const amount = typeof raw.amount === 'number' ? raw.amount : Number(raw.amount);
  if (!Number.isFinite(amount)) return null;
  const snapshot: EditableSnapshot = { description: raw.description, amount, transactionDate: raw.transactionDate };
  if (typeof raw.category === 'string') snapshot.category = raw.category;
  const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined;
  return { snapshot, updatedAt };
}

type Failure = { kind: 'auth' | 'retryable' | 'terminal' | 'conflict'; message: string };
type AttemptOutcome = 'done' | 'failed' | 'gone' | 'auth' | 'retryable';

function toSnapshot(payload: OfflineCreatePayload): EditableSnapshot {
  const snapshot: EditableSnapshot = { description: payload.description, amount: payload.amount, transactionDate: payload.transactionDate };
  if (payload.category !== undefined) snapshot.category = payload.category;
  return snapshot;
}

class AbandonedError extends Error {
  constructor() {
    super('Item pertencia a outra conta quando a sessão mudou.');
    this.name = 'AbandonedError';
  }
}

function describeFailure(error: unknown, op: OfflineItem['op']): Failure {
  // Item 14: sessão aberta sem rede com a opção ligada. O item não foi tentado no servidor: fica
  // pendente, sem contar falha, e a rodada para até a sessão ser renovada com a internet de volta.
  if (error instanceof OfflineReadError) return { kind: 'auth', message: 'Sem conexão com o servidor.' };
  if (!(error instanceof ApiError)) {
    // DELETE sem resposta: ambíguo, não dá para afirmar que falhou nem que o item continua na lista.
    if (op === 'delete') return { kind: 'retryable', message: UNCONFIRMED_DELETE_MESSAGE };
    return { kind: 'retryable', message: 'Sem conexão com o servidor.' };
  }
  if (error.status === 401) return { kind: 'auth', message: 'Sua sessão expirou. Entre novamente.' };
  // DELETE que ficou sem resposta do servidor também é ambíguo (pode ter apagado).
  if (op === 'delete' && (error.status === 408 || error.status === 429 || error.status >= 500)) {
    return { kind: 'retryable', message: UNCONFIRMED_DELETE_MESSAGE };
  }
  if (error.status === 408) return { kind: 'retryable', message: 'O servidor demorou para responder.' };
  if (error.status === 429) return { kind: 'retryable', message: 'O servidor está ocupado. Tente novamente em instantes.' };
  if (error.status >= 500) return { kind: 'retryable', message: 'O servidor não respondeu corretamente. Tente novamente.' };
  if (error.status === 409 && error.code === 'IDEMPOTENCY_KEY_REUSED') {
    return { kind: 'terminal', message: 'Houve um conflito com outro envio. Descarte este item e crie-o de novo.' };
  }
  if (error.status === 409 && error.code === 'IDEMPOTENCY_IN_PROGRESS') {
    // O mesmo envio ainda está sendo processado do outro lado; esperar e repetir resolve.
    return { kind: 'retryable', message: 'O servidor ainda está processando este envio.' };
  }
  if (error.status === 409 && error.code === 'STALE_VERSION') {
    if (op === 'update' || op === 'delete') return { kind: 'conflict', message: op === 'update' ? CONFLICT_MESSAGE : 'Este lançamento mudou em outro aparelho.' };
    return { kind: 'terminal', message: 'Este lançamento mudou em outro aparelho e não foi salvo.' };
  }
  if (error.status === 404 && op === 'update') {
    return { kind: 'terminal', message: 'Este lançamento não existe mais no servidor. Toque em Descartar para tirá-lo das Pendências.' };
  }
  if (error.status === 400 || error.status === 422) {
    return {
      kind: 'terminal',
      message: op === 'delete'
        ? 'Não foi possível remover este lançamento: o servidor não aceitou o pedido. Atualize a lista e tente de novo.'
        : op === 'update'
          ? 'O servidor não aceitou a alteração. Confira os dados e toque em Descartar.'
          : 'O servidor não aceitou este lançamento. Confira os dados e toque em Descartar.',
    };
  }
  return {
    kind: 'terminal',
    message: op === 'delete'
      ? 'O servidor recusou a remoção. O lançamento continua na sua lista; toque em Tentar de novo ou Descartar.'
      : op === 'update'
        ? 'O servidor recusou a alteração. Toque em Tentar de novo ou Descartar.'
        : 'O servidor recusou este lançamento. Toque em Tentar de novo ou Descartar.',
  };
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
  private checked = false;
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
      // Sem conta ativa (login/cadastro): a checagem de conexão continua valendo para as telas.
      void this.syncNow();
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
    const idempotencyKey = this.newKey();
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
   * Edita um lançamento. Item ainda local tem o conteúdo trocado na própria criação (nada é enviado
   * separado); item do servidor vira uma edição na fila com o updatedAt conhecido como referência.
   */
  async submitUpdate(input: { resource: OfflineResource; serverId: string; expectedUpdatedAt?: string; payload: OfflineCreatePayload }): Promise<UpdateResult> {
    const userId = this.requireUser();
    const current = this.queue(userId);
    const local = Q.findItem(current, input.serverId);
    if (local && local.op === 'create') {
      if (local.status === 'sending') {
        throw new OfflineSubmitError('Este lançamento está sendo enviado agora. Espere um instante e tente de novo.');
      }
      const wasFailed = local.status === 'failed';
      this.update(userId, queue => Q.editLocalCreate(queue, input.serverId, input.payload));
      await this.persist(userId);
      if (!wasFailed) return { status: 'queued' };
      // O item tinha falhado: com o conteúdo novo, tenta enviar de novo agora.
      await this.syncNow();
      return Q.findItem(this.queue(userId), input.serverId) ? { status: 'queued' } : { status: 'sent' };
    }
    if (local && local.op === 'update') {
      if (local.status === 'sending') {
        throw new OfflineSubmitError('Este lançamento está sendo enviado agora. Espere um instante e tente de novo.');
      }
      if (local.errorKind === 'conflict' && local.conflict) {
        // Ainda em conflito: a tela precisa mostrar a comparação antes de salvar outra alteração.
        return { status: 'conflict', itemId: local.id, conflict: local.conflict };
      }
    }
    if (local && local.op === 'delete') return { status: 'queued' };
    const existing = Q.findUpdate(current, input.serverId);
    if (existing && existing.status === 'sending') {
      throw new OfflineSubmitError('Este lançamento está sendo enviado agora. Espere um instante e tente de novo.');
    }
    if (existing && existing.errorKind === 'conflict' && existing.conflict) {
      return { status: 'conflict', itemId: existing.id, conflict: existing.conflict };
    }
    const id = existing ? existing.id : `${UPDATE_PREFIX}${this.newId()}`;
    this.update(userId, queue => Q.addUpdate(queue, {
      id,
      resource: input.resource,
      serverId: input.serverId,
      expectedUpdatedAt: input.expectedUpdatedAt,
      payload: input.payload,
      createdAt: new Date(this.now()).toISOString(),
    }));
    await this.persist(userId);
    const before = this.completedRounds;
    await this.syncNow();
    let item = Q.findItem(this.queue(userId), id);
    if (item && item.status === 'pending' && !item.error && !item.nextAttemptAt && this.completedRounds === before) {
      await this.syncNow();
      item = Q.findItem(this.queue(userId), id);
    }
    if (!item) return { status: 'sent' };
    if (item.status === 'failed') {
      if (item.op === 'update' && item.errorKind === 'conflict' && item.conflict) {
        return { status: 'conflict', itemId: item.id, conflict: item.conflict };
      }
      this.update(userId, queue => Q.removeItem(queue, id));
      await this.persist(userId);
      throw new OfflineSubmitError(item.error ?? 'Não foi possível salvar a alteração.');
    }
    return { status: 'queued' };
  }

  /**
   * Resolve um conflito: usa a versão do celular por cima da atual do servidor ("mesmo assim",
   * no caso de remoção), fica com a do servidor e descarta a do celular, ou mantém as duas
   * (a versão do celular vira um lançamento novo).
   */
  async resolveConflict(id: string, choice: ConflictChoice): Promise<ConflictResult> {
    const userId = this.requireUser();
    const item = Q.findItem(this.queue(userId), id);
    if (!item || item.op === 'create' || item.errorKind !== 'conflict' || !('conflict' in item) || !item.conflict) return 'discarded';
    const conflict = item.conflict;
    if (choice.type === 'use-server') {
      this.update(userId, queue => Q.removeItem(queue, id));
      await this.persist(userId);
      return 'discarded';
    }
    if (choice.type === 'keep-both') {
      if (item.op !== 'update') return 'discarded';
      const createId = `${LOCAL_PREFIX}${this.newId()}`;
      const custom = choice.description?.trim();
      const payload = { ...item.payload, description: custom || item.payload.description };
      this.update(userId, queue => {
        const withoutUpdate = Q.removeItem(queue, id);
        return Q.addCreate(withoutUpdate, {
          id: createId,
          resource: item.resource,
          payload,
          idempotencyKey: this.newKey(),
          createdAt: new Date(this.now()).toISOString(),
        });
      });
      await this.persist(userId);
      const before = this.completedRounds;
      await this.syncNow();
      let created = Q.findItem(this.queue(userId), createId);
      if (created && created.status === 'pending' && !created.error && !created.nextAttemptAt && this.completedRounds === before) {
        await this.syncNow();
        created = Q.findItem(this.queue(userId), createId);
      }
      if (!created) return 'sent';
      if (created.status === 'failed') {
        this.update(userId, queue => Q.removeItem(queue, createId));
        await this.persist(userId);
        throw new OfflineSubmitError(created.error ?? 'Não foi possível salvar a alteração como novo lançamento.');
      }
      return 'queued';
    }
    // use-local: reenvia a operação do celular usando como referência a versão atual do servidor.
    // Sem updatedAt no corpo (servidor antigo), o cabeçalho fica de fora e a operação é incondicional.
    this.update(userId, queue => Q.patchItem(queue, id, {
      status: 'pending',
      attempts: 0,
      expectedUpdatedAt: conflict.serverUpdatedAt,
      error: undefined,
      errorKind: undefined,
      nextAttemptAt: undefined,
      conflict: undefined,
    }));
    await this.persist(userId);
    const before = this.completedRounds;
    await this.syncNow();
    let after = Q.findItem(this.queue(userId), id);
    if (after && after.status === 'pending' && !after.error && !after.nextAttemptAt && this.completedRounds === before) {
      await this.syncNow();
      after = Q.findItem(this.queue(userId), id);
    }
    if (!after) return 'sent';
    if (after.status === 'failed') return 'failed';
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
    const pendingUpdate = Q.findUpdate(current, input.serverId);
    // Uma edição que ainda não foi enviada não muda a versão do servidor: a remoção parte dela.
    const expectedUpdatedAt = input.expectedUpdatedAt ?? pendingUpdate?.expectedUpdatedAt;
    const id = existing ? existing.id : `${DELETE_PREFIX}${this.newId()}`;
    if (existing) {
      this.update(userId, queue => Q.resetFailed(queue, id));
    } else {
      this.update(userId, queue => {
        const cleaned = pendingUpdate && pendingUpdate.status !== 'sending' ? Q.withoutUpdate(queue, input.serverId) : queue;
        return Q.addDelete(cleaned, {
          id,
          resource: input.resource,
          serverId: input.serverId,
          expectedUpdatedAt,
          summary: input.summary,
          createdAt: new Date(this.now()).toISOString(),
        });
      });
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
    // Conflito não se resolve repetindo: a tela manda a escolha por resolveConflict.
    if (item.errorKind === 'conflict') return;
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

  /** Refaz a checagem real de conexão agora, mesmo sem fila ou conta ativa, e atualiza `online`. */
  async refreshOnline(): Promise<boolean> {
    if (this.disposed) return this.online;
    const online = await this.deps.checkOnline();
    if (this.disposed) return online;
    this.setOnline(online);
    return online;
  }

  /** Libera o temporizador pendente (desmontagem do provedor). */
  dispose(): void {
    this.disposed = true;
    this.clearTimer();
  }

  private async runLoop(): Promise<void> {
    this.clearTimer();
    const userId = this.activeUserId;
    if (!userId) {
      // Logado fora: só atualiza o estado de conexão para login/cadastro saberem se há servidor.
      const online = await this.deps.checkOnline();
      if (this.activeUserId === null && !this.disposed) this.setOnline(online);
      return;
    }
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
    // Remoções "não sincronizou" por falta de resposta podem ter sido apagadas no servidor (só a
    // resposta se perdeu): com a rede de volta, reconsulta antes de qualquer novo envio.
    if (this.queue(userId).items.some(item => item.op === 'delete' && item.status === 'failed' && item.errorKind === 'retryable')) {
      await this.reconcileUnconfirmedDeletes(userId);
    }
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
    const found = Q.findItem(this.queue(userId), id);
    if (!found || found.status !== 'pending' || this.inFlight.has(id) || this.activeUserId !== userId) return 'gone';
    this.inFlight.add(id);
    // Item legado com Idempotency-Key fora do formato UUID: a chave é regenerada NO ENVIO e
    // persistida ANTES do POST (o finance-service recusa a chave inválida na conversão, sem gravar
    // lançamento nem chave; a nova UUID evita o 400 terminal para sempre). Chave já UUID fica
    // intacta: se já criou, reenviar a mesma é replay idempotente, não duplica.
    let item = found;
    if (item.op === 'create') {
      const migrated = Q.migrateLegacyCreateKey(item, () => this.newKey());
      if (migrated) {
        item = migrated;
        this.update(userId, queue => Q.patchItem(queue, id, { idempotencyKey: migrated.idempotencyKey }));
      }
    }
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
        // DELETE sem resposta confirmada é ambíguo: o servidor pode já ter apagado e só a resposta
        // ter se perdido. Antes de dizer que falhou, reconsulta: se o lançamento não existe mais,
        // a remoção está feita (sem repetir o DELETE nem criar outra operação).
        if (item.op === 'delete' && failure.kind === 'retryable' && await this.deleteAlreadyApplied(item)) {
          this.update(userId, queue => Q.removeItem(queue, id));
          outcome = 'done';
        } else if (failure.kind === 'auth') {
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
        } else if (failure.kind === 'conflict' && (item.op === 'update' || item.op === 'delete')) {
          const server = error instanceof ApiError ? readServerSnapshot(error.problem) : null;
          if (server) {
            const local: EditableSnapshot = item.op === 'update'
              ? toSnapshot(item.payload)
              : { description: item.summary.description, amount: item.summary.amount, transactionDate: item.summary.transactionDate };
            const conflict: OfflineConflict = {
              itemId: id,
              local,
              server: server.snapshot,
              ...(server.updatedAt ? { serverUpdatedAt: server.updatedAt } : {}),
            };
            this.update(userId, queue2 => Q.patchItem(queue2, id, {
              status: 'failed',
              attempts: priorFailures + 1,
              error: failure.message,
              errorKind: 'conflict',
              conflict,
            }));
          } else {
            // Sem o estado atual no corpo não há como mostrar a comparação; falha como definitiva.
            this.update(userId, queue2 => Q.patchItem(queue2, id, {
              status: 'failed',
              attempts: priorFailures + 1,
              error: item.op === 'delete'
                ? 'Este lançamento mudou em outro aparelho e não foi removido. Confira a lista e tente de novo.'
                : 'Este lançamento mudou em outro aparelho e a alteração não foi salva. Atualize a lista para ver a versão mais recente e toque em Descartar.',
              errorKind: 'terminal',
            }));
          }
          outcome = 'failed';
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

  /** true só quando o servidor responde que o lançamento já não existe; falha ou 200 = não confirmado. */
  private async deleteAlreadyApplied(item: OfflineItem): Promise<boolean> {
    const probe = this.deps.api.confirmDeleteGone;
    if (!probe || item.op !== 'delete') return false;
    try {
      return (await this.deps.authorizedRequest(token => probe(token, item.resource, item.serverId))) === true;
    } catch {
      return false;
    }
  }

  /** Remoções "não sincronizou" por falta de resposta: se o servidor já não tem o item, a remoção está feita. */
  private async reconcileUnconfirmedDeletes(userId: string): Promise<void> {
    const candidates = this.queue(userId).items.filter(item => item.op === 'delete' && item.status === 'failed' && item.errorKind === 'retryable');
    let changed = false;
    for (const item of candidates) {
      if (this.disposed || this.activeUserId !== userId) return;
      const current = Q.findItem(this.queue(userId), item.id);
      if (!current || current.status !== 'failed' || current.errorKind !== 'retryable') continue;
      if (!(await this.deleteAlreadyApplied(current))) continue;
      this.update(userId, queue => Q.removeItem(queue, item.id));
      changed = true;
    }
    if (!changed) return;
    await this.persist(userId);
    this.deps.onSynced?.();
  }

  private send(token: string, item: OfflineItem): Promise<unknown> {
    const { api } = this.deps;
    if (item.op === 'create') {
      return item.resource === 'expense'
        ? api.createExpense(token, item.payload, item.idempotencyKey)
        : api.createIncome(token, item.payload, item.idempotencyKey);
    }
    if (item.op === 'update') {
      return item.resource === 'expense'
        ? api.updateExpense(token, item.serverId, item.payload, item.expectedUpdatedAt)
        : api.updateIncome(token, item.serverId, item.payload, item.expectedUpdatedAt);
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
    this.checked = true;
    this.emit();
  }

  private emit(): void {
    this.deps.onQueueChanged?.({ userId: this.activeUserId, items: this.items(), online: this.online, checked: this.checked });
  }

  private requireUser(): string {
    if (!this.activeUserId) throw new OfflineSubmitError('Sua sessão expirou. Entre novamente.');
    return this.activeUserId;
  }

  private newId(): string {
    if (this.deps.newId) return this.deps.newId();
    return Q.createUuid();
  }

  /**
   * Idempotency-Key vai no cabeçalho que o finance-service declara como UUID. O gerador é sempre
   * UUID forte (expo-crypto via Q.createUuid), mesmo que `deps.newId` (ids locais) devolva outra
   * coisa: a chave sai do contrato local, nunca daquele override.
   */
  private newKey(): string {
    return this.deps.newUuid ? this.deps.newUuid() : Q.createUuid();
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
