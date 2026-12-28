import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'test-renderer';

import {
  addSource, expireSource, pdfBytes, resetFakeFileSystem, sharedPdfCacheBytes, sharedPdfCacheFiles,
} from './expo-file-system-double';
import type { PendingSharedPdfContextValue } from './pending-pdf-context';
import type { SharedPdfPayload } from './types';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SOURCE = 'content://com.android.providers.downloads.documents/document/42';
const OUTRO = 'content://com.android.externalstorage.documents/document/99';

const testState = vi.hoisted(() => ({
  payloads: [] as Array<{ value: string; mimeType?: string; shareType?: string }>,
  clearCalls: 0,
  urlListeners: new Set<() => void>(),
  appStateListeners: new Set<(state: string) => void>(),
  unmountSubscriptions: 0,
}));

vi.mock('expo-file-system', async () => (await import('./expo-file-system-double')).expoFileSystemDouble());
vi.mock('expo-sharing', () => ({
  getSharedPayloads: () => testState.payloads,
  clearSharedPayloads: () => {
    testState.clearCalls += 1;
    testState.payloads = [];
  },
}));
vi.mock('expo-linking', () => ({
  addEventListener: (event: string, listener: () => void) => {
    if (event === 'url') testState.urlListeners.add(listener);
    return {
      remove: () => {
        testState.unmountSubscriptions += 1;
        testState.urlListeners.delete(listener);
      },
    };
  },
}));
vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);
  return {
    AppState: {
      addEventListener: (event: string, listener: (state: string) => void) => {
        if (event === 'change') testState.appStateListeners.add(listener);
        return { remove: () => testState.appStateListeners.delete(listener) };
      },
    },
    Text: host('Text'),
  };
});

import { SHARED_PDF_SAVE_FAILED_MESSAGE, SHARED_PDF_SOURCE_UNREADABLE_MESSAGE, SHARED_PDF_TOO_LARGE_MESSAGE, SHARED_PDF_UNREADABLE_MESSAGE } from '@/core/api/pdf-import-messages';
import { usePendingSharedPdf } from './pending-pdf-context';
import { SharedPdfProvider } from './shared-pdf-provider';

const roots: Root[] = [];
let probe: PendingSharedPdfContextValue | null = null;

function Probe() {
  probe = usePendingSharedPdf();
  return null;
}

async function flush(ticks = 24) {
  for (let index = 0; index < ticks; index += 1) await Promise.resolve();
}

async function mountProvider() {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<SharedPdfProvider><Probe /></SharedPdfProvider>);
    await flush();
  });
  roots.push(root);
  return root;
}

async function settle() {
  await act(async () => {
    await flush();
  });
}

async function fireUrl() {
  await act(async () => {
    for (const listener of [...testState.urlListeners]) listener();
    await flush();
  });
}

async function setAppState(state: string) {
  await act(async () => {
    for (const listener of [...testState.appStateListeners]) listener(state);
    await flush();
  });
}

async function unmount(root: Root) {
  await act(async () => { root.unmount(); });
  const index = roots.indexOf(root);
  if (index >= 0) roots.splice(index, 1);
}

function share(value: string, mimeType = 'application/pdf'): SharedPdfPayload {
  return { value, mimeType, shareType: 'file' };
}

describe('SharedPdfProvider: PDF recebido pelo compartilhamento do Android', () => {
  beforeEach(() => {
    resetFakeFileSystem();
    testState.payloads = [];
    testState.clearCalls = 0;
    testState.urlListeners.clear();
    testState.appStateListeners.clear();
    testState.unmountSubscriptions = 0;
    probe = null;
  });

  afterEach(async () => {
    while (roots.length) await unmount(roots[roots.length - 1]);
  });

  it('app fechado (abertura fria): copia o PDF para a cache ao montar e o deixa à espera do utilizador', async () => {
    const bytes = pdfBytes(140);
    addSource(SOURCE, bytes);
    testState.payloads = [share(SOURCE)];
    await mountProvider();
    expect(probe?.pending).not.toBeNull();
    expect(probe?.pending?.size).toBe(140);
    expect(probe?.pending?.uri).toMatch(/^file:\/\/\/cache\/shared-pdf\/[^/]+\.pdf$/);
    expect(probe?.notice).toBeNull();
    expect(probe?.receiving).toBe(false);
    // O payload nativo foi limpo; o arquivo está na cache do app.
    expect(testState.clearCalls).toBe(1);
    expect(testState.payloads).toEqual([]);
    expect(sharedPdfCacheFiles()).toHaveLength(2);
    // Nada de envio automático: o provider não conhece rede nem API; só entrega os bytes à tela.
    const readBack = await probe!.readBytes();
    expect(readBack.byteLength).toBe(140);
    expect([...sharedPdfCacheBytes(probe!.pending!.uri.split('/').pop()!) ?? []]).toEqual([...bytes]);
  });

  it('a cópia é feita na chegada: se o URI original expirar logo depois, a leitura no envio continua funcionando', async () => {
    const bytes = pdfBytes(160);
    addSource(SOURCE, bytes);
    testState.payloads = [share(SOURCE)];
    await mountProvider();
    expireSource(SOURCE);
    const readBack = await probe!.readBytes();
    expect(readBack.byteLength).toBe(160);
    expect([...readBack]).toEqual([...bytes]);
  });

  it('sem payload e sem pendente guardado: nada à espera e não está mais recebendo', async () => {
    await mountProvider();
    expect(probe?.pending).toBeNull();
    expect(probe?.notice).toBeNull();
    expect(probe?.receiving).toBe(false);
    expect(testState.clearCalls).toBe(0);
    expect(sharedPdfCacheFiles()).toEqual([]);
  });

  it('PDF acima do limite na chegada: aviso honesto, nada copiado para a cache, sem travar', async () => {
    const big = 'content://outro/app/grande';
    addSource(big, pdfBytes(64), { declaredSize: 5 * 1024 * 1024 + 1 });
    testState.payloads = [share(big)];
    await mountProvider();
    expect(probe?.pending).toBeNull();
    expect(probe?.notice).toEqual({ code: 'TOO_LARGE', message: SHARED_PDF_TOO_LARGE_MESSAGE });
    expect(probe?.receiving).toBe(false);
    expect(sharedPdfCacheFiles()).toEqual([]);
    expect(testState.clearCalls).toBe(1);
  });

  it('arquivo que não é PDF: aviso de ilegível, nada copiado', async () => {
    const notPdf = 'content://outro/app/texto';
    addSource(notPdf, new TextEncoder().encode('não é pdf'));
    testState.payloads = [share(notPdf)];
    await mountProvider();
    expect(probe?.pending).toBeNull();
    expect(probe?.notice).toEqual({ code: 'UNREADABLE', message: SHARED_PDF_UNREADABLE_MESSAGE });
    expect(sharedPdfCacheFiles()).toEqual([]);
  });

  it('URI que não abre: aviso de origem ilegível', async () => {
    testState.payloads = [share('content://outro/app/sumiu')];
    await mountProvider();
    expect(probe?.pending).toBeNull();
    expect(probe?.notice?.code).toBe('SOURCE_UNREADABLE');
    expect(probe?.notice?.message).toBe(SHARED_PDF_SOURCE_UNREADABLE_MESSAGE);
  });

  it('erro inesperado ao guardar ainda vira aviso e não deixa a tela presa em "recebendo"', async () => {
    addSource(SOURCE, pdfBytes(80));
    testState.payloads = [share(SOURCE)];
    // Sem o diretório cache alcançável o armazenamento devolve SAVE_FAILED; aqui forçamos a falha de escrita.
    const { fakeFs } = await import('./expo-file-system-double');
    fakeFs.failWrite = () => true;
    await mountProvider();
    expect(probe?.pending).toBeNull();
    expect(probe?.notice).toEqual({ code: 'SAVE_FAILED', message: SHARED_PDF_SAVE_FAILED_MESSAGE });
    expect(probe?.receiving).toBe(false);
    expect(sharedPdfCacheFiles()).toEqual([]);
    fakeFs.failWrite = null;
  });

  it('processo morto entre o compartilhamento e o login: o arquivo sobrevive e é retomado ao reabrir', async () => {
    const bytes = pdfBytes(150);
    addSource(SOURCE, bytes);
    testState.payloads = [share(SOURCE)];
    const first = await mountProvider();
    const id = probe!.pending!.id;
    await unmount(first);
    // O processo morreu: o URI do outro app expirou e o estado em memória sumiu.
    expireSource(SOURCE);
    testState.payloads = [];
    // Reabertura: o provider relê a cache do app.
    await mountProvider();
    expect(probe?.pending?.id).toBe(id);
    expect(probe?.notice).toBeNull();
    expect((await probe!.readBytes()).byteLength).toBe(150);
    expect(testState.clearCalls).toBe(1);
  });

  it('app aberto (abertura quente): o evento de URL do listener nativo dispara o recebimento sem reiniciar o app', async () => {
    addSource(SOURCE, pdfBytes(130));
    const root = await mountProvider();
    expect(probe?.pending).toBeNull();
    expect(testState.urlListeners.size).toBe(1);
    // Nada mudou ainda; chega o compartilhamento com o app já aberto.
    testState.payloads = [share(SOURCE)];
    await fireUrl();
    expect(probe?.pending?.size).toBe(130);
    expect(probe?.notice).toBeNull();
    expect(sharedPdfCacheFiles()).toHaveLength(2);
    expect(testState.clearCalls).toBe(1);
    // O mesmo provider continua montado (não houve remontagem).
    expect(roots[0]).toBe(root);
  });

  it('o mesmo compartilhamento não é processado duas vezes (evento de URL + app voltando a ficar ativo)', async () => {
    addSource(SOURCE, pdfBytes(130));
    await mountProvider();
    testState.payloads = [share(SOURCE)];
    await act(async () => {
      for (const listener of [...testState.urlListeners]) listener();
      for (const listener of [...testState.appStateListeners]) listener('active');
      await flush();
    });
    const firstPending = probe?.pending;
    expect(firstPending).not.toBeNull();
    expect(sharedPdfCacheFiles()).toHaveLength(2);
    expect(testState.clearCalls).toBe(1);

    const { fakeFs } = await import('./expo-file-system-double');
    const fileEntries = [...fakeFs.files.keys()].filter(uri => uri.endsWith('.pdf'));
    expect(fileEntries).toHaveLength(1);

    // Outro ciclo active sem payload novo não cria cópia nem troca o pendente.
    await setAppState('background');
    await setAppState('active');
    expect(probe?.pending).toEqual(firstPending);
    expect(sharedPdfCacheFiles()).toEqual([`${firstPending!.id}.pdf`, 'pending.json'].sort());
    expect(testState.clearCalls).toBe(1);
  });

  it('um segundo compartilhamento substitui o primeiro e a cópia antiga some da cache', async () => {
    addSource(SOURCE, pdfBytes(130));
    addSource(OUTRO, pdfBytes(170));
    await mountProvider();
    testState.payloads = [share(SOURCE)];
    await fireUrl();
    const firstId = probe!.pending!.id;
    testState.payloads = [share(OUTRO)];
    await fireUrl();
    const secondId = probe!.pending!.id;
    expect(secondId).not.toBe(firstId);
    expect(probe?.pending?.size).toBe(170);
    expect(sharedPdfCacheFiles()).toEqual([`${secondId}.pdf`, 'pending.json'].sort());
  });

  it('um compartilhamento inválido depois de um válido mostra o aviso e não deixa o PDF antigo para trás', async () => {
    addSource(SOURCE, pdfBytes(130));
    addSource(OUTRO, new TextEncoder().encode('texto'));
    await mountProvider();
    testState.payloads = [share(SOURCE)];
    await fireUrl();
    expect(probe?.pending).not.toBeNull();
    testState.payloads = [share(OUTRO)];
    await fireUrl();
    expect(probe?.pending).toBeNull();
    expect(probe?.notice?.code).toBe('UNREADABLE');
    expect(sharedPdfCacheFiles()).toEqual([]);
  });

  it('descartar apaga a cópia da cache e volta ao estado vazio', async () => {
    addSource(SOURCE, pdfBytes(130));
    testState.payloads = [share(SOURCE)];
    await mountProvider();
    await act(async () => { await probe!.discard(); await flush(); });
    expect(probe?.pending).toBeNull();
    expect(probe?.notice).toBeNull();
    expect(sharedPdfCacheFiles()).toEqual([]);
    await expect(probe!.readBytes()).rejects.toThrow();
    // Reabrir o app não traz o PDF descartado de volta.
    await mountProvider();
    expect(probe?.pending).toBeNull();
  });

  it('concluir a importação apaga a cópia da cache; reabrir o app não reoferece o PDF', async () => {
    addSource(SOURCE, pdfBytes(130));
    testState.payloads = [share(SOURCE)];
    const root = await mountProvider();
    await act(async () => { await probe!.complete(); await flush(); });
    expect(probe?.pending).toBeNull();
    expect(sharedPdfCacheFiles()).toEqual([]);
    await unmount(root);
    await mountProvider();
    expect(probe?.pending).toBeNull();
    expect(sharedPdfCacheFiles()).toEqual([]);
  });

  it('um compartilhamento novo depois de concluir volta a funcionar e limpa o aviso', async () => {
    const notPdf = 'content://outro/app/texto';
    addSource(notPdf, new TextEncoder().encode('texto'));
    addSource(SOURCE, pdfBytes(130));
    testState.payloads = [share(notPdf)];
    await mountProvider();
    expect(probe?.notice?.code).toBe('UNREADABLE');
    testState.payloads = [share(SOURCE)];
    await fireUrl();
    expect(probe?.notice).toBeNull();
    expect(probe?.pending?.size).toBe(130);
  });

  it('desmontar cancela as assinaturas de URL e de estado do app', async () => {
    const root = await mountProvider();
    expect(testState.urlListeners.size).toBe(1);
    expect(testState.appStateListeners.size).toBe(1);
    await unmount(root);
    expect(testState.urlListeners.size).toBe(0);
    expect(testState.appStateListeners.size).toBe(0);
  });
});
