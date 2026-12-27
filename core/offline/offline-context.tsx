import { useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { AppState } from 'react-native';
import * as Network from 'expo-network';

import { createExpense, createIncome, deleteExpense, deleteIncome, getExpense, getIncome, updateExpense, updateIncome } from '@/core/api/finance-api';
import { useAuth } from '@/core/auth/auth-context';
import { useNotifyRefreshHint } from '@/core/refresh/refresh-context';

import { OfflineContext, type OfflineContextValue } from './context';
import { OfflineController, createMemoryStorage, isResourceGone, type OfflineApi, type OfflineStorage } from './controller';
import { checkOnline } from './network';
import { createFileOfflineStorage } from './storage';
import type { OfflineItem } from './types';

const PENDING_SYNC_INTERVAL_MS = 20_000;

const api: OfflineApi = {
  createExpense: (token, payload, idempotencyKey) =>
    createExpense(token, { description: payload.description, amount: payload.amount, transactionDate: payload.transactionDate, category: payload.category ?? 'OTHER' }, { idempotencyKey }),
  createIncome: (token, payload, idempotencyKey) =>
    createIncome(token, { description: payload.description, amount: payload.amount, transactionDate: payload.transactionDate }, { idempotencyKey }),
  deleteExpense: (token, id, expectedUpdatedAt) => deleteExpense(token, id, { expectedUpdatedAt }),
  deleteIncome: (token, id, expectedUpdatedAt) => deleteIncome(token, id, { expectedUpdatedAt }),
  updateExpense: (token, id, payload, expectedUpdatedAt) =>
    updateExpense(token, id, { description: payload.description, amount: payload.amount, transactionDate: payload.transactionDate, category: payload.category ?? 'OTHER' }, { expectedUpdatedAt }),
  updateIncome: (token, id, payload, expectedUpdatedAt) =>
    updateIncome(token, id, { description: payload.description, amount: payload.amount, transactionDate: payload.transactionDate }, { expectedUpdatedAt }),
  confirmDeleteGone: async (token, resource, serverId) => {
    try {
      await (resource === 'expense' ? getExpense(token, serverId) : getIncome(token, serverId));
      return false;
    } catch (error) {
      return isResourceGone(error);
    }
  },
};

type ProviderProps = PropsWithChildren<{
  /** Para testes: substitui o armazenamento em arquivo, a checagem de rede e a API. */
  storage?: OfflineStorage;
  checkOnlineImpl?: () => Promise<boolean>;
  apiImpl?: OfflineApi;
}>;

/**
 * Dona da fila offline da conta logada. Carrega a fila da conta ao entrar, sincroniza ao abrir,
 * ao voltar para o app, quando a rede muda e a cada 20 s enquanto houver pendência.
 */
export function OfflineProvider({ children, storage, checkOnlineImpl, apiImpl }: ProviderProps) {
  const { user, isRestoring, accessToken, authorizedRequest, isLocalOnly } = useAuth();
  const notifyRefreshHint = useNotifyRefreshHint();
  const userId = !isRestoring && accessToken ? user?.id ?? null : null;
  const [snapshot, setSnapshot] = useState<{ items: OfflineItem[]; online: boolean; checked: boolean }>({ items: [], online: false, checked: false });
  const authorizedRef = useRef(authorizedRequest);
  authorizedRef.current = authorizedRequest;
  const notifyRef = useRef(notifyRefreshHint);
  notifyRef.current = notifyRefreshHint;
  const storageRef = useRef(storage);
  storageRef.current = storage;
  const onlineRef = useRef(checkOnlineImpl);
  onlineRef.current = checkOnlineImpl;
  const apiRef = useRef(apiImpl);
  apiRef.current = apiImpl;
  const controllerRef = useRef<OfflineController | null>(null);

  if (!controllerRef.current) {
    const resolveStorage = (): OfflineStorage => {
      if (!storageRef.current) {
        try {
          storageRef.current = createFileOfflineStorage();
        } catch {
          // Sem o módulo de arquivos: a fila continua valendo em memória enquanto o app estiver aberto.
          storageRef.current = createMemoryStorage();
        }
      }
      return storageRef.current;
    };
    const resolveApi = (): OfflineApi => apiRef.current ?? api;
    controllerRef.current = new OfflineController({
      storage: {
        load: id => resolveStorage().load(id),
        save: (id, queue) => resolveStorage().save(id, queue),
      },
      api: {
        createExpense: (token, payload, key) => resolveApi().createExpense(token, payload, key),
        createIncome: (token, payload, key) => resolveApi().createIncome(token, payload, key),
        deleteExpense: (token, id, expected) => resolveApi().deleteExpense(token, id, expected),
        deleteIncome: (token, id, expected) => resolveApi().deleteIncome(token, id, expected),
        updateExpense: (token, id, payload, expected) => resolveApi().updateExpense(token, id, payload, expected),
        updateIncome: (token, id, payload, expected) => resolveApi().updateIncome(token, id, payload, expected),
        confirmDeleteGone: (token, resource, serverId) => resolveApi().confirmDeleteGone?.(token, resource, serverId) ?? Promise.resolve(false),
      },
      authorizedRequest: operation => authorizedRef.current(operation),
      checkOnline: () => (onlineRef.current ?? checkOnline)(),
      onQueueChanged: next => setSnapshot({ items: next.items, online: next.online, checked: Boolean(next.checked) }),
      onSynced: () => notifyRef.current(),
    });
  }
  const controller = controllerRef.current;

  useEffect(() => {
    void controller.setActiveUser(userId);
  }, [controller, userId]);

  // Item 14: a sessão local (aberta sem rede) virou sessão de verdade — a fila drena com o token real.
  const wasLocalOnly = useRef(Boolean(isLocalOnly));
  useEffect(() => {
    const previous = wasLocalOnly.current;
    wasLocalOnly.current = Boolean(isLocalOnly);
    if (previous && !isLocalOnly && controller.activeUser) void controller.syncNow();
  }, [controller, isLocalOnly]);

  useEffect(() => {
    const subscription = AppState.addEventListener?.('change', nextState => {
      if (nextState === 'active' && controller.activeUser) void controller.syncNow();
      if (nextState === 'active' && !controller.activeUser) void controller.refreshOnline();
    });
    // Rede caindo ou voltando reflete logo no estado compartilhado (telas dependem dele).
    const networkSubscription = Network.addNetworkStateListener?.((event: { isConnected?: boolean | null; isInternetReachable?: boolean | null }) => {
      if (event.isConnected === false || event.isInternetReachable === false) {
        controller.refreshOnline();
        return;
      }
      if (controller.activeUser) void controller.syncNow();
      else controller.refreshOnline();
    });
    return () => {
      subscription?.remove?.();
      networkSubscription?.remove?.();
    };
  }, [controller]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (controller.activeUser && controller.hasPending()) void controller.syncNow();
    }, PENDING_SYNC_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [controller]);

  useEffect(() => () => controller.dispose(), [controller]);

  const value = useMemo<OfflineContextValue>(() => ({
    items: snapshot.items,
    online: snapshot.online,
    offline: snapshot.checked && !snapshot.online,
    refreshOnline: () => controller.refreshOnline(),
    hasPending: snapshot.items.some(item => item.status === 'pending' || item.status === 'sending'),
    submitCreate: (resource, payload) => controller.submitCreate({ resource, payload }),
    submitUpdate: (resource, serverId, payload, expectedUpdatedAt) => controller.submitUpdate({ resource, serverId, payload, expectedUpdatedAt }),
    resolveConflict: (itemId, choice) => controller.resolveConflict(itemId, choice),
    removeEntry: (resource, serverId, summary, expectedUpdatedAt) => controller.removeEntry({ resource, serverId, summary, expectedUpdatedAt }),
    retry: id => controller.retry(id),
    discard: id => controller.discard(id),
    syncNow: () => controller.syncNow(),
  }), [controller, snapshot.items, snapshot.online, snapshot.checked]);

  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}
