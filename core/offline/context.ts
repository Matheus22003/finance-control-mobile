import { createContext, useContext } from 'react';

import { OfflineSubmitError, type RemoveResult, type SubmitResult } from './controller';
import type { OfflineCreatePayload, OfflineItem, OfflineResource, OfflineSummary } from './types';

export type OfflineContextValue = {
  items: OfflineItem[];
  /** Última checagem real (rede do aparelho + /health). Começa em falso até a primeira confirmação. */
  online: boolean;
  hasPending: boolean;
  submitCreate(resource: OfflineResource, payload: OfflineCreatePayload): Promise<SubmitResult>;
  removeEntry(resource: OfflineResource, serverId: string, summary: OfflineSummary, expectedUpdatedAt?: string): Promise<RemoveResult>;
  retry(id: string): Promise<void>;
  discard(id: string): Promise<void>;
  syncNow(): Promise<void>;
};

/** Usado só fora do provedor (testes de tela isolados): nada pendente e nenhuma ação offline. */
const detached: OfflineContextValue = {
  items: [],
  online: true,
  hasPending: false,
  submitCreate: async () => { throw new OfflineSubmitError('Não foi possível salvar agora. Tente novamente.'); },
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
