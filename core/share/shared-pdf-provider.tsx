import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import * as Linking from 'expo-linking';
import * as Sharing from 'expo-sharing';

import { SHARED_PDF_SAVE_FAILED_MESSAGE } from '@/core/api/pdf-import-messages';

import { PendingSharedPdfContext, type PendingSharedPdfContextValue } from './pending-pdf-context';
import { createSharedPdfStore, type SharedPdfStore } from './pending-pdf-store';
import type { PendingSharedPdf, SharedPdfNotice, SharedPdfPayload } from './types';

// Recebe o PDF vindo do compartilhamento do Android e o guarda na cache do app assim que ele chega
// (app fechado ou aberto), antes de qualquer tela. Não decide nada pelo utilizador: só deixa o
// arquivo à espera na tela de importação, que continua pedindo Extrato/Fatura e o toque em importar.
//
// Abertura fria: o provider monta e lê o payload que o listener nativo do expo-sharing guardou.
// App aberto: o listener nativo emite o evento 'url' do Linking (e o app volta a ficar ativo); o
// mesmo caminho roda de novo. O payload nativo é limpo depois de lido e as chegadas passam por uma
// fila serial, então o mesmo compartilhamento nunca é processado duas vezes.
export function SharedPdfProvider({ children }: { children: ReactNode }) {
  const storeRef = useRef<SharedPdfStore | null>(null);
  if (!storeRef.current) storeRef.current = createSharedPdfStore();
  const store = storeRef.current;

  const [pending, setPending] = useState<PendingSharedPdf | null>(null);
  const [notice, setNotice] = useState<SharedPdfNotice | null>(null);
  // Só começa em "recebendo" quando o listener nativo já tem um compartilhamento à espera
  // (abertura fria pelo compartilhamento); abrir a importação pelo app não mostra "Lendo…" à toa.
  const [receiving, setReceiving] = useState(() => readIncomingPayloads().length > 0);
  const pendingRef = useRef<PendingSharedPdf | null>(null);
  const mountedRef = useRef(true);
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  const serial = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const next = queueRef.current.then(task, task);
    queueRef.current = next.then(() => undefined, () => undefined);
    return next;
  }, []);

  function readIncomingPayloads(): SharedPdfPayload[] {
    try {
      return ((Sharing.getSharedPayloads() ?? []) as SharedPdfPayload[]);
    } catch {
      return [];
    }
  }

  async function intakeNow(announce: boolean) {
    const payloads = await readIncomingPayloads();
    if (!payloads.length) return;
    if (announce && mountedRef.current) setReceiving(true);
    try {
      const result = await store.intake(payloads);
      if (mountedRef.current) {
        if (result.status === 'pending') {
          pendingRef.current = result.pending;
          setPending(result.pending);
          setNotice(null);
        } else if (result.status === 'rejected') {
          pendingRef.current = null;
          setPending(null);
          setNotice(result.notice);
        }
      }
    } catch {
      if (mountedRef.current) {
        pendingRef.current = null;
        setPending(null);
        setNotice({ code: 'SAVE_FAILED', message: SHARED_PDF_SAVE_FAILED_MESSAGE });
      }
    } finally {
      // O payload nativo já foi transformado em cópia na cache (ou recusado): não é lido de novo.
      try { Sharing.clearSharedPayloads(); } catch { /* some com o processo de qualquer forma */ }
      if (announce && mountedRef.current) setReceiving(false);
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    void serial(async () => {
      try {
        const saved = await store.loadPending();
        if (mountedRef.current && saved) {
          pendingRef.current = saved;
          setPending(saved);
          setNotice(null);
        }
      } catch { /* sem pendente guardado */ }
      await intakeNow(false);
      if (mountedRef.current) setReceiving(false);
    });
    const urlSubscription = Linking.addEventListener('url', () => { void serial(() => intakeNow(true)); });
    const stateSubscription = AppState.addEventListener('change', state => {
      if (state === 'active') void serial(() => intakeNow(true));
    });
    return () => {
      mountedRef.current = false;
      try { urlSubscription?.remove(); } catch { /* assinatura já encerrada */ }
      try { stateSubscription?.remove(); } catch { /* assinatura já encerrada */ }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const readBytes = useCallback(async () => {
    const current = pendingRef.current;
    if (!current) throw new Error('Nenhum PDF recebido.');
    return store.readBytes(current);
  }, [store]);

  const discard = useCallback(async () => {
    const current = pendingRef.current;
    pendingRef.current = null;
    if (mountedRef.current) {
      setPending(null);
      setNotice(null);
    }
    if (current) await serial(() => store.discard(current));
  }, [serial, store]);

  const complete = useCallback(async () => {
    const current = pendingRef.current;
    pendingRef.current = null;
    if (mountedRef.current) setPending(null);
    if (current) await serial(() => store.complete(current));
  }, [serial, store]);

  const clearNotice = useCallback(() => {
    if (mountedRef.current) setNotice(null);
  }, []);

  const value = useMemo<PendingSharedPdfContextValue>(() => ({
    pending, notice, receiving, readBytes, discard, complete, clearNotice,
  }), [pending, notice, receiving, readBytes, discard, complete, clearNotice]);

  return <PendingSharedPdfContext.Provider value={value}>{children}</PendingSharedPdfContext.Provider>;
}
