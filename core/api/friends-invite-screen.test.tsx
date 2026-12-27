import { act, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// Os spies têm de ser estáveis entre renders: se a identidade de `show` mudar, o `load` do ecrã
// muda, o efeito do refresh volta a correr e a tela entra em ciclo. Foi o que travou a 1.ª versão.
const testState = vi.hoisted(() => ({
  discreet: { show: vi.fn() },
  notice: { show: vi.fn(), close: vi.fn() },
}));

const authorizedRequest = async <T,>(operation: (token: string) => Promise<T>): Promise<T> => operation('token');

vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);
  return {
    ActivityIndicator: host('ActivityIndicator'),
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    RefreshControl: host('RefreshControl'),
    StyleSheet: { create: (styles: Record<string, unknown>) => styles },
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
  };
});
vi.mock('expo-router', () => ({ router: { push: vi.fn(), back: vi.fn(), replace: vi.fn() } }));
vi.mock('@/components/Brand', () => ({ Brand: () => null }));
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return { Screen: ({ children }: { children?: ReactNode }) => React.createElement('Screen', null, children) };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/components/DiscreetNotice', () => ({ useDiscreetNotice: () => testState.discreet }));
vi.mock('@/components/OfflineNotice', () => ({
  OfflineNotice: () => null,
  useOfflineGate: (): [string | null, (action: string) => void] => [null, () => undefined],
}));
vi.mock('@/components/NoticeDialog', async () => {
  const React = await import('react');
  return {
    NoticeDialog: () => null,
    useNoticeDialog: () => [null, testState.notice.show, testState.notice.close],
  };
});
vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({ accessToken: 'token', isRestoring: false, authorizedRequest }),
}));
vi.mock('@/core/refresh/refresh-context', async () => {
  const React = await import('react');
  return {
    useScreenRefresh: (load: () => void | Promise<void>) => {
      const loadRef = React.useRef(load);
      loadRef.current = load;
      React.useEffect(() => { void loadRef.current(); }, [load]);
    },
  };
});
vi.mock('@/core/offline/context', () => ({
  useOffline: () => ({ items: [], online: true, offline: false, hasPending: false, refreshOnline: async () => true }),
}));

import Friends from '@/app/(tabs)/friends';

const roots: Root[] = [];
let fetchMock: ReturnType<typeof vi.fn>;

async function flush(ticks = 14) {
  for (let index = 0; index < ticks; index += 1) await Promise.resolve();
}
function getTextContent(instance: TestInstance): string {
  return instance.children.map(child => (typeof child === 'string' ? child : getTextContent(child))).join('');
}
async function renderScreen(element: ReactElement) {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => { root.render(element); await flush(); });
  roots.push(root);
  return root;
}
function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

describe('Amigos: convite confirma só o recebimento (P6)', () => {
  beforeEach(() => {
    testState.discreet.show.mockReset();
    testState.notice.show.mockReset();
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/friends/requests') && init?.method === 'POST') {
        // Resposta neutra da família A: 202 sem corpo, igual para conta real e inexistente.
        return new Response(null, { status: 202 });
      }
      if (target.includes('/friends')) return json([]);
      if (target.includes('/groups')) return json([]);
      throw new Error('Unexpected request: ' + target);
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => { root.unmount(); });
    }
    vi.unstubAllGlobals();
  });

  async function invite(root: Root, email: string) {
    const input = root.container.queryAll(instance => instance.type === 'TextInput', { includeSelf: true })[0]!;
    await act(async () => {
      input.props.onChangeText?.(email);
      await flush();
    });
    const button = root.container.queryAll(
      instance => instance.type === 'Pressable' && getTextContent(instance).includes('Enviar convite'),
      { includeSelf: true },
    )[0]!;
    await act(async () => {
      button.props.onPress?.();
      await flush();
    });
  }

  it('com 202 sem corpo mostra a confirmação de recebimento, sem prometer entrega', async () => {
    const root = await renderScreen(<Friends />);
    await invite(root, 'alguem@example.invalid');

    const post = fetchMock.mock.calls.filter(call => String(call[0]).includes('/friends/requests'));
    expect(post).toHaveLength(1);
    expect((post[0]![1] as RequestInit).method).toBe('POST');

    expect(testState.discreet.show).toHaveBeenCalledTimes(1);
    const [title, message] = testState.discreet.show.mock.calls[0]!;
    expect(title).toBe('Pedido de amizade registado');
    expect(message).toContain('Recebemos o seu pedido');
    expect(message).not.toContain('A pessoa receberá');
    expect(testState.notice.show).not.toHaveBeenCalled();
  });

  it('com erro real mostra o aviso de falha com mensagem própria, sem eco do servidor', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/friends/requests') && init?.method === 'POST') {
        return json({ detail: 'No other Finance Control user was found with this email.' }, 404);
      }
      if (target.includes('/friends')) return json([]);
      if (target.includes('/groups')) return json([]);
      throw new Error('Unexpected request: ' + target);
    });
    const root = await renderScreen(<Friends />);
    await invite(root, 'nao-existe@example.invalid');

    expect(testState.discreet.show).not.toHaveBeenCalled();
    expect(testState.notice.show).toHaveBeenCalledTimes(1);
    const [title, message] = testState.notice.show.mock.calls[0]!;
    expect(title).toBe('Não foi possível convidar');
    expect(message).not.toContain('No other');
    expect(message).not.toContain('found');
  });
});
