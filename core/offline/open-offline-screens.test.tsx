import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/**
 * Item 14 — telas: a opção nas Configurações (O2 atrás do guard, O3 texto do risco onde se liga)
 * e o selo de desatualizado no ecrã (C2: visível sem tocar em nada, com a hora da última
 * sincronização; C5: some quando a sessão é de verdade).
 */

type AuthShape = {
  accessToken: string | null;
  isRestoring: boolean;
  user: { id: string; email: string; displayName: string } | null;
  openOfflineEnabled: boolean;
  isLocalOnly: boolean;
  lastSyncedAt: string | null;
  setOpenOffline: ReturnType<typeof vi.fn>;
  renewSession: ReturnType<typeof vi.fn>;
  signOut: ReturnType<typeof vi.fn>;
};

const testState = vi.hoisted(() => ({
  auth: null as unknown as AuthShape,
  localData: { stale: false, lastSyncedAt: null as string | null, retry: vi.fn(async () => false) },
  redirectTo: null as string | null,
  push: vi.fn(),
  back: vi.fn(),
}));

vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);
  return {
    ActivityIndicator: host('ActivityIndicator'),
    Keyboard: { addListener: () => ({ remove: () => undefined }) },
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Modal: host('Modal'),
    Platform: { OS: 'android' },
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    StyleSheet: { create: (styles: Record<string, unknown>) => styles, absoluteFill: {} },
    Switch: host('Switch'),
    Text: host('Text'),
    View: host('View'),
  };
});
vi.mock('react-native-safe-area-context', async () => {
  const React = await import('react');
  const double = await vi.importActual<typeof import('@/core/ui/safe-area-test-double')>('@/core/ui/safe-area-test-double');
  return {
    ...double.safeAreaTestDouble(),
    SafeAreaView: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) => React.createElement('SafeAreaView', props, children),
  };
});
vi.mock('expo-router', async () => {
  const React = await import('react');
  return {
    Redirect: ({ href }: { href: string }) => {
      testState.redirectTo = href;
      return React.createElement('Redirect', { href });
    },
    router: { push: testState.push, back: testState.back },
    useFocusEffect: () => undefined,
  };
});
vi.mock('@/components/Brand', () => ({ Brand: () => null }));
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/core/auth/auth-context', () => ({ useAuth: () => testState.auth }));
vi.mock('@/core/offline/local-data-context', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/offline/local-data-context')>();
  return { ...actual, useLocalData: () => testState.localData };
});

import { Text } from 'react-native';

import { Screen } from '@/components/Screen';
import { SafeAreaProvider, TEST_FRAME, ZERO_INSETS } from '@/core/ui/safe-area-test-double';
import Settings, { OFFLINE_OPTION_LABEL, OFFLINE_RISK_TEXT } from '@/app/settings';

const roots: Root[] = [];

function getTextContent(instance: TestInstance): string {
  return instance.children.map(child => (typeof child === 'string' ? child : getTextContent(child))).join('');
}
function getAllText(root: Root): string {
  return root.container.queryAll(instance => instance.type === 'Text', { includeSelf: true }).map(getTextContent).join(' | ');
}
function pressables(root: Root, label: string): TestInstance[] {
  return root.container.queryAll(instance => instance.type === 'Pressable' && (instance.props.accessibilityLabel === label || getTextContent(instance) === label), { includeSelf: true });
}
async function flush(ticks = 12) {
  for (let index = 0; index < ticks; index += 1) await Promise.resolve();
}
async function render(element: ReactNode) {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<SafeAreaProvider initialMetrics={{ frame: TEST_FRAME, insets: ZERO_INSETS }}>{element}</SafeAreaProvider>);
    await flush();
  });
  roots.push(root);
  return root;
}

function auth(overrides: Partial<AuthShape> = {}): AuthShape {
  return {
    accessToken: 'token',
    isRestoring: false,
    user: { id: 'user-a', email: 'a@example.invalid', displayName: 'Pessoa A' },
    openOfflineEnabled: false,
    isLocalOnly: false,
    lastSyncedAt: null,
    setOpenOffline: vi.fn(async () => undefined),
    renewSession: vi.fn(async () => true),
    signOut: vi.fn(async () => undefined),
    ...overrides,
  };
}

beforeEach(() => {
  testState.auth = auth();
  testState.localData = { stale: false, lastSyncedAt: null, retry: vi.fn(async () => false) };
  testState.redirectTo = null;
  testState.push.mockReset();
  testState.back.mockReset();
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
});

describe('item 14 — Configurações (O2/O3)', () => {
  it('O2: sem sessão, o ecrã não abre a opção: manda para o login e não mostra o interruptor', async () => {
    testState.auth = auth({ accessToken: null, user: null });
    const root = await render(<Settings />);
    expect(testState.redirectTo).toBe('/login');
    expect(root.container.queryAll(instance => instance.type === 'Switch', { includeSelf: true })).toHaveLength(0);
    expect(getAllText(root)).not.toContain(OFFLINE_OPTION_LABEL);
  });

  it('O2: durante a hidratação da sessão não mostra nada do ecrã (nem a opção)', async () => {
    testState.auth = auth({ isRestoring: true });
    const root = await render(<Settings />);
    expect(root.container.queryAll(instance => instance.type === 'Switch', { includeSelf: true })).toHaveLength(0);
    expect(getAllText(root)).toBe('');
  });

  it('O1/O3: com sessão e a opção desligada, o interruptor está desligado e o texto do risco diz o que acontece', async () => {
    const root = await render(<Settings />);
    const switches = root.container.queryAll(instance => instance.type === 'Switch', { includeSelf: true });
    expect(switches).toHaveLength(1);
    expect(switches[0]!.props.value).toBe(false);
    expect(switches[0]!.props.accessibilityLabel).toBe(OFFLINE_OPTION_LABEL);
    const text = getAllText(root);
    expect(text).toContain('Desligada: sem internet, o app pede login como hoje.');
    // O3: o texto nomeia o risco concreto, não uma advertência genérica.
    expect(text).toContain('quem tiver este aparelho desbloqueado vê os dados locais');
    expect(text).toContain(OFFLINE_RISK_TEXT);
    expect(text).not.toContain('pode haver riscos de segurança');
    // E diz o que se ganha e que desligar apaga.
    expect(text).toContain('Desligar esta opção, ou sair da conta, apaga os dados locais de leitura guardados neste aparelho.');
    expect(text).toContain('Os lançamentos ainda não enviados continuam guardados');
  });

  it('O3/O4: ligar pede confirmação com o risco e só depois liga; desligar chama setOpenOffline(false)', async () => {
    const root = await render(<Settings />);
    await act(async () => {
      root.container.queryAll(instance => instance.type === 'Switch', { includeSelf: true })[0]!.props.onValueChange?.(true);
      await flush();
    });
    // Ainda não ligou: o diálogo de confirmação está em cima, com o risco nas palavras certas.
    expect(testState.auth.setOpenOffline).not.toHaveBeenCalled();
    const withDialog = getAllText(root);
    expect(withDialog).toContain('Ligar «abrir sem internet»?');
    expect(withDialog).toContain('quem tiver este aparelho desbloqueado vê os dados locais do app, mesmo sem saber a sua senha');
    await act(async () => {
      pressables(root, 'Ligar')[0]!.props.onPress?.();
      await flush();
    });
    expect(testState.auth.setOpenOffline).toHaveBeenCalledWith(true);
  });

  it('O3: cancelar a confirmação não liga nada', async () => {
    const root = await render(<Settings />);
    await act(async () => {
      root.container.queryAll(instance => instance.type === 'Switch', { includeSelf: true })[0]!.props.onValueChange?.(true);
      await flush();
    });
    await act(async () => {
      pressables(root, 'Cancelar')[0]!.props.onPress?.();
      await flush();
    });
    expect(testState.auth.setOpenOffline).not.toHaveBeenCalled();
    expect(getAllText(root)).not.toContain('Ligar «abrir sem internet»?');
  });

  it('com a opção ligada, o interruptor está aceso, diz o estado e chama setOpenOffline(false) ao desligar', async () => {
    testState.auth = auth({ openOfflineEnabled: true, lastSyncedAt: new Date(2026, 11, 27, 9, 12).toISOString() });
    const root = await render(<Settings />);
    const switches = root.container.queryAll(instance => instance.type === 'Switch', { includeSelf: true });
    expect(switches[0]!.props.value).toBe(true);
    const text = getAllText(root);
    expect(text).toContain('Ligada: sem internet, o app abre com os dados locais e o selo de desatualizado.');
    expect(text).toContain('Última sincronização: 27/12/2026 às 09:12');
    await act(async () => {
      switches[0]!.props.onValueChange?.(false);
      await flush();
    });
    expect(testState.auth.setOpenOffline).toHaveBeenCalledWith(false);
  });

  it('na sessão local (aberta sem internet) oferece verificar a ligação agora', async () => {
    testState.auth = auth({ isLocalOnly: true, openOfflineEnabled: true, accessToken: 'local-session' });
    const root = await render(<Settings />);
    expect(getAllText(root)).toContain('Você abriu o app sem internet com os dados locais. Ligue a internet e verifique para sincronizar.');
    await act(async () => {
      pressables(root, 'Tentar atualizar agora')[0]!.props.onPress?.();
      await flush();
    });
    expect(testState.auth.renewSession).toHaveBeenCalledOnce();
  });
});

describe('item 14 — selo de desatualizado no ecrã (C2/C5)', () => {
  it('C2: com a sessão local, o selo aparece no topo sem tocar em nada e diz de quando são os dados', async () => {
    testState.localData = { stale: true, lastSyncedAt: new Date(2026, 11, 27, 9, 12).toISOString(), retry: vi.fn(async () => true) };
    const root = await render(<Screen><Text>conteudo da tela</Text></Screen>);
    const alerts = root.container.queryAll(instance => instance.props.accessibilityRole === 'alert', { includeSelf: true });
    expect(alerts).toHaveLength(1);
    expect(getTextContent(alerts[0]!)).toContain('Desatualizado desde 27/12/2026 às 09:12');
    // O selo vem antes do conteúdo da tela.
    const text = getAllText(root);
    expect(text.indexOf('Desatualizado desde')).toBeLessThan(text.indexOf('conteudo da tela'));
  });

  it('C2: o selo traz o botão «Tentar atualizar agora» que tenta renovar a sessão', async () => {
    testState.localData = { stale: true, lastSyncedAt: new Date(2026, 11, 27, 9, 12).toISOString(), retry: vi.fn(async () => true) };
    const root = await render(<Screen><Text>conteudo</Text></Screen>);
    await act(async () => {
      pressables(root, 'Tentar atualizar agora')[0]!.props.onPress?.();
      await flush();
    });
    expect(testState.localData.retry).toHaveBeenCalledOnce();
  });

  it('C5: sem sessão local (sessão de verdade), o selo não aparece', async () => {
    testState.localData = { stale: false, lastSyncedAt: '2026-12-27T09:12:00.000Z', retry: vi.fn(async () => true) };
    const root = await render(<Screen><Text>conteudo da tela</Text></Screen>);
    const text = getAllText(root);
    expect(text).not.toContain('Desatualizado');
    expect(text).toContain('conteudo da tela');
    expect(root.container.queryAll(instance => instance.props.accessibilityRole === 'alert', { includeSelf: true })).toHaveLength(0);
  });

  it('o selo coexiste com o rodapé fixo do Screen', async () => {
    testState.localData = { stale: true, lastSyncedAt: null, retry: vi.fn(async () => true) };
    const root = await render(<Screen footer={<Text>Salvar lançamento</Text>}><Text>conteudo</Text></Screen>);
    expect(getAllText(root)).toContain('Desatualizado');
    expect(getAllText(root)).toContain('Salvar lançamento');
  });
});
