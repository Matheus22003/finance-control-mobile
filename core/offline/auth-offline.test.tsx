import { act, useSyncExternalStore, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import { ApiError } from '@/core/api/request';
import { OfflineContext, type OfflineContextValue } from '@/core/offline/context';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const testState = vi.hoisted(() => ({
  online: true,
  listeners: new Set<() => void>(),
  refreshOnline: vi.fn(async () => testState.online),
  signIn: vi.fn(),
  register: vi.fn(),
  resend: vi.fn(),
  dismissKeyboard: vi.fn(),
}));

function setOnline(online: boolean) {
  testState.online = online;
  for (const listener of [...testState.listeners]) listener();
}

function OfflineHarness({ children }: { children: ReactNode }) {
  const online = useSyncExternalStore(
    listener => {
      testState.listeners.add(listener);
      return () => {
        testState.listeners.delete(listener);
      };
    },
    () => testState.online,
  );
  const value: OfflineContextValue = {
    items: [],
    online,
    offline: !online,
    refreshOnline: () => testState.refreshOnline(),
    hasPending: false,
    submitCreate: async () => 'sent',
    submitUpdate: async () => ({ status: 'sent' }),
    resolveConflict: async () => 'sent',
    removeEntry: async () => 'done',
    retry: async () => undefined,
    discard: async () => undefined,
    syncNow: async () => undefined,
  };
  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);
  return {
    ActivityIndicator: host('ActivityIndicator'),
    Keyboard: { dismiss: testState.dismissKeyboard },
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
  Redirect: () => null,
}));
vi.mock('@/components/Brand', () => ({ Brand: () => null }));
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return { Screen: ({ children }: { children?: ReactNode }) => React.createElement('Screen', null, children) };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({ accessToken: null, isRestoring: false, signIn: testState.signIn }),
}));
vi.mock('@/core/auth/mobile-auth-api', () => ({
  registerMobileAccount: testState.register,
  resendMobileConfirmation: testState.resend,
}));

import Login from '@/app/login';
import Register from '@/app/register';

const roots: Root[] = [];

async function render(element: ReactNode) {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<OfflineHarness>{element}</OfflineHarness>);
  });
  roots.push(root);
  return root;
}

function getTextContent(instance: TestInstance): string {
  return instance.children.map(child => (typeof child === 'string' ? child : getTextContent(child))).join('');
}

function getAllText(root: Root): string {
  return root.container.queryAll(instance => instance.type === 'Text', { includeSelf: true }).map(getTextContent).join(' | ');
}

function byRole(root: Root, role: string, name?: string): TestInstance[] {
  return root.container.queryAll(
    instance => instance.props.accessibilityRole === role && (name === undefined || instance.props.accessibilityLabel === name || getTextContent(instance) === name),
    { includeSelf: true },
  );
}

function input(root: Root, label: string): TestInstance {
  const match = root.container.queryAll(
    instance => instance.type === 'TextInput' && (instance.props.accessibilityLabel === label || instance.props.placeholder === label),
    { includeSelf: true },
  )[0];
  if (!match) throw new Error('Expected input ' + label);
  return match;
}

async function press(root: Root, role: string, name: string) {
  const target = byRole(root, role, name)[0];
  if (!target) throw new Error('Expected ' + role + ' ' + name);
  await act(async () => {
    target.props.onPress?.();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function fillLogin(root: Root) {
  const inputs = root.container.queryAll(instance => instance.type === 'TextInput');
  expect(inputs).toHaveLength(2);
  await act(async () => {
    inputs[0]!.props.onChangeText?.('pessoa@example.invalid');
    inputs[1]!.props.onChangeText?.('SenhaFicticia123!');
  });
}

function loginInputs(root: Root) {
  return root.container.queryAll(instance => instance.type === 'TextInput');
}

async function fillRegister(root: Root) {
  await act(async () => {
    input(root, 'Nome').props.onChangeText?.('Pessoa Ficticia');
    input(root, 'E-mail').props.onChangeText?.('pessoa@example.invalid');
    input(root, 'Senha').props.onChangeText?.('SenhaFicticia123!');
    input(root, 'Confirme a senha').props.onChangeText?.('SenhaFicticia123!');
  });
}

beforeEach(() => {
  testState.online = true;
  testState.listeners.clear();
  testState.refreshOnline.mockReset();
  testState.refreshOnline.mockImplementation(async () => testState.online);
  testState.signIn.mockReset();
  testState.register.mockReset();
  testState.resend.mockReset();
  testState.dismissKeyboard.mockReset();
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
});

describe('login without connection', () => {
  it('turns off sign-in with a clear message and keeps the typed data', async () => {
    testState.online = false;
    const root = await render(<Login />);
    expect(getAllText(root)).toContain('Sem conexão com o servidor. Entre quando estiver com internet.');

    await fillLogin(root);
    await press(root, 'button', 'Entrar');

    expect(testState.signIn).not.toHaveBeenCalled();
    expect(testState.dismissKeyboard).toHaveBeenCalled();
    // Rechecked the real connection once before turning the action off.
    expect(testState.refreshOnline).toHaveBeenCalledOnce();
    expect(getAllText(root)).toContain('Sem conexão com o servidor');
    expect(getAllText(root)).toContain('Para entrar na sua conta, conecte-se à internet e tente novamente.');
    expect(loginInputs(root)[0]!.props.value).toBe('pessoa@example.invalid');
    expect(loginInputs(root)[1]!.props.value).toBe('SenhaFicticia123!');
    expect(testState.signIn).not.toHaveBeenCalled();
  });

  it('signs in as before when the server is reachable', async () => {
    testState.signIn.mockResolvedValue(undefined);
    const root = await render(<Login />);
    expect(getAllText(root)).not.toContain('Sem conexão com o servidor');
    await fillLogin(root);
    await press(root, 'button', 'Entrar');
    expect(testState.signIn).toHaveBeenCalledWith('pessoa@example.invalid', 'SenhaFicticia123!');
    expect(testState.refreshOnline).not.toHaveBeenCalled();
  });

  it('lets sign-in go through when the connection came back after the screen showed offline', async () => {
    testState.online = false;
    const root = await render(<Login />);
    await fillLogin(root);
    testState.signIn.mockResolvedValue(undefined);
    testState.refreshOnline.mockImplementation(async () => {
      setOnline(true);
      return true;
    });
    await press(root, 'button', 'Entrar');
    expect(testState.signIn).toHaveBeenCalledOnce();
    expect(getAllText(root)).not.toContain('Sem conexão com o servidor');
  });
});

describe('register without connection', () => {
  it('turns off account creation and resend with clear messages, without calling the server', async () => {
    testState.online = false;
    const root = await render(<Register />);
    expect(getAllText(root)).toContain('Sem conexão com o servidor. Para criar sua conta, conecte-se à internet e tente novamente.');

    await fillRegister(root);
    await press(root, 'button', 'Criar conta');

    expect(testState.register).not.toHaveBeenCalled();
    expect(testState.refreshOnline).toHaveBeenCalledOnce();
    expect(getAllText(root)).toContain('Para criar sua conta, conecte-se à internet e tente novamente.');
    expect(input(root, 'E-mail').props.value).toBe('pessoa@example.invalid');

    // Online, o cadastro segue; se a conexão cair depois, o reenvio fica desligado com aviso.
    await act(async () => { setOnline(true); });
    testState.register.mockResolvedValue({ email: 'pessoa@example.invalid', message: 'ok' });
    await press(root, 'button', 'Criar conta');
    expect(testState.register).toHaveBeenCalledOnce();
    expect(getAllText(root)).toContain('Próximos passos');

    await act(async () => { setOnline(false); });
    await press(root, 'button', 'Reenviar e-mail de confirmação');
    expect(testState.resend).not.toHaveBeenCalled();
    expect(getAllText(root)).toContain('Para reenviar o e-mail de confirmação, conecte-se à internet e tente novamente.');
  });

  it('still validates the form before anything else when offline', async () => {
    testState.online = false;
    const root = await render(<Register />);
    await press(root, 'button', 'Criar conta');
    expect(getAllText(root)).toContain('Informe um e-mail válido.');
    expect(testState.register).not.toHaveBeenCalled();
  });

  it('shows server errors as before when online', async () => {
    testState.register.mockRejectedValue(new ApiError('Email already registered', 409));
    const root = await render(<Register />);
    await fillRegister(root);
    await press(root, 'button', 'Criar conta');
    expect(getAllText(root)).toContain('Não foi possível criar sua conta agora. Tente novamente.');
    expect(getAllText(root)).not.toContain('Sem conexão com o servidor');
  });
});
