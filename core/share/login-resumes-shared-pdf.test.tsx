import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'test-renderer';

import type { PendingSharedPdfContextValue } from '@/core/share/pending-pdf-context';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const testState = vi.hoisted(() => ({
  accessToken: 'token-1' as string | null,
  redirects: [] as Array<{ href?: unknown }>,
  shared: {
    pending: null, notice: null, receiving: false, readBytes: async () => new Uint8Array(), discard: async () => {}, complete: async () => {}, clearNotice: () => {},
  } as PendingSharedPdfContextValue,
}));

vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);
  return {
    ActivityIndicator: host('ActivityIndicator'),
    Keyboard: { dismiss: vi.fn() },
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    StyleSheet: { absoluteFill: {}, create: (styles: Record<string, unknown>) => styles },
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
  };
});
vi.mock('expo-router', () => ({
  Link: ({ children }: { children?: ReactNode }) => children,
  Redirect: (props: { href?: unknown }) => {
    testState.redirects.push(props);
    return null;
  },
}));
vi.mock('@/components/Brand', () => ({ Brand: () => null }));
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return { Screen: ({ children }: { children?: ReactNode }) => React.createElement('Screen', null, children) };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({ accessToken: testState.accessToken, isRestoring: false, signIn: vi.fn() }),
}));
vi.mock('@/core/offline/context', () => ({
  useOffline: () => ({ offline: false, refreshOnline: async () => true }),
}));
vi.mock('@/core/share/pending-pdf-context', async () => {
  const actual = await vi.importActual<typeof import('@/core/share/pending-pdf-context')>('@/core/share/pending-pdf-context');
  return { ...actual, usePendingSharedPdf: () => testState.shared };
});

import Login from '@/app/login';

const roots: Root[] = [];

async function renderLogin() {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => { root.render(<Login />); });
  roots.push(root);
  return root;
}

const pending = { id: 'recebido-1', size: 120, receivedAt: '2026-12-28T12:00:00.000Z', uri: 'file:///cache/shared-pdf/recebido-1.pdf' };

describe('login com PDF recebido pelo compartilhamento', () => {
  beforeEach(() => {
    testState.accessToken = 'token-1';
    testState.redirects.length = 0;
    testState.shared = {
      pending: null, notice: null, receiving: false, readBytes: async () => new Uint8Array(), discard: async () => {}, complete: async () => {}, clearNotice: () => {},
    };
  });

  afterEach(async () => {
    while (roots.length) await act(async () => { roots.pop()?.unmount(); });
  });

  it('deslogado: continua no login (sem redirecionar) enquanto o PDF fica guardado', async () => {
    testState.accessToken = null;
    testState.shared = { ...testState.shared, pending };
    const root = await renderLogin();
    expect(testState.redirects).toEqual([]);
    expect(root.container.queryAll(instance => instance.props.accessibilityRole === 'button').length).toBeGreaterThan(0);
  });

  it('depois do login, com PDF à espera, retoma a importação em /import-pdf', async () => {
    testState.shared = { ...testState.shared, pending };
    await renderLogin();
    expect(testState.redirects.at(-1)?.href).toBe('/import-pdf');
  });

  it('depois do login, com recusa de PDF recebido (ex.: grande demais), também vai para /import-pdf mostrar o aviso', async () => {
    testState.shared = { ...testState.shared, notice: { code: 'TOO_LARGE', message: 'grande demais' } };
    await renderLogin();
    expect(testState.redirects.at(-1)?.href).toBe('/import-pdf');
  });

  it('sem PDF recebido, o login continua indo para a home', async () => {
    await renderLogin();
    expect(testState.redirects.at(-1)?.href).toBe('/');
  });

  it('só em leitura durante o recebimento (ainda lendo): login vai para a home; a importação aparece quando o arquivo chegar', async () => {
    testState.shared = { ...testState.shared, receiving: true };
    await renderLogin();
    expect(testState.redirects.at(-1)?.href).toBe('/');
  });
});
