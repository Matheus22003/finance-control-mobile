import { createContext, useContext } from 'react';

import type { PendingSharedPdf, SharedPdfNotice } from './types';

export type PendingSharedPdfContextValue = {
  /** PDF recebido pelo compartilhamento, já copiado para a cache do app, à espera do utilizador. */
  pending: PendingSharedPdf | null;
  /** Recusa honesta da última chegada (grande demais, ilegível, origem fechada, falha ao guardar). */
  notice: SharedPdfNotice | null;
  /** true enquanto o app ainda está lendo/guardando um PDF recém-recebido. */
  receiving: boolean;
  readBytes: () => Promise<Uint8Array<ArrayBuffer>>;
  discard: () => Promise<void>;
  complete: () => Promise<void>;
  clearNotice: () => void;
};

const unavailable = () => Promise.reject(new Error('Nenhum PDF recebido.'));

// Fora do provider (testes de tela isolados) o contexto responde como "nenhum PDF recebido":
// a tela continua exatamente como antes, só com o seletor de arquivo.
export const PendingSharedPdfContext = createContext<PendingSharedPdfContextValue>({
  pending: null,
  notice: null,
  receiving: false,
  readBytes: unavailable,
  discard: () => Promise.resolve(),
  complete: () => Promise.resolve(),
  clearNotice: () => {},
});

export function usePendingSharedPdf() {
  return useContext(PendingSharedPdfContext);
}
