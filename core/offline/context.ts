import { createContext, useContext } from 'react';

import { OfflineSubmitError, type ConflictResult, type RemoveResult, type SubmitResult, type UpdateResult } from './controller';
import type { ConflictChoice, OfflineCreatePayload, OfflineItem, OfflineResource, OfflineSummary } from './types';

export type OfflineContextValue = {
  items: OfflineItem[];
  /** Última checagem real (rede do aparelho + /health). Começa em falso até a primeira confirmação. */
  online: boolean;
  /** Verdadeiro só depois de uma checagem real que não alcançou o servidor (antes de checar, fica falso). */
  offline: boolean;
  /** Refaz a checagem real de conexão agora (mesmo sem fila) e atualiza `online`. */
  refreshOnline(): Promise<boolean>;
  hasPending: boolean;
  submitCreate(resource: OfflineResource, payload: OfflineCreatePayload): Promise<SubmitResult>;
  /** Edita um lançamento; offline vai para a fila e um conflito volta como `{ status: 'conflict' }`. */
  submitUpdate(resource: OfflineResource, serverId: string, payload: OfflineCreatePayload, expectedUpdatedAt?: string): Promise<UpdateResult>;
  resolveConflict(itemId: string, choice: ConflictChoice): Promise<ConflictResult>;
  removeEntry(resource: OfflineResource, serverId: string, summary: OfflineSummary, expectedUpdatedAt?: string): Promise<RemoveResult>;
  retry(id: string): Promise<void>;
  discard(id: string): Promise<void>;
  syncNow(): Promise<void>;
};

/** Usado só fora do provedor (testes de tela isolados): nada pendente e nenhuma ação offline. */
const detached: OfflineContextValue = {
  items: [],
  online: true,
  offline: false,
  refreshOnline: async () => true,
  hasPending: false,
  submitCreate: async () => { throw new OfflineSubmitError('Não foi possível salvar agora. Tente novamente.'); },
  submitUpdate: async () => { throw new OfflineSubmitError('Não foi possível salvar agora. Tente novamente.'); },
  resolveConflict: async () => 'sent',
  removeEntry: async () => 'done',
  retry: async () => undefined,
  discard: async () => undefined,
  syncNow: async () => undefined,
};

export const OfflineContext = createContext<OfflineContextValue | null>(null);

export function useOffline(): OfflineContextValue {
  return useContext(OfflineContext) ?? detached;
}

export { OfflineSubmitError };
