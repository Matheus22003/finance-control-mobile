import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import { ApiError } from '@/core/api/request';
import Login from '@/app/login';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const testState = vi.hoisted(() => ({
  dismissKeyboard: vi.fn(),
  signIn: vi.fn(),
}));

vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);

  return {
    ActivityIndicator: host('ActivityIndicator'),
    Keyboard: { dismiss: testState.dismissKeyboard },
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    StyleSheet: {
      absoluteFill: {},
      create: (styles: Record<string, unknown>) => styles,
    },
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
  return {
    Screen: ({ children }: { children?: ReactNode }) => React.createElement('Screen', null, children),
  };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({ accessToken: null, isRestoring: false, signIn: testState.signIn }),
}));

const roots: Root[] = [];

async function renderLogin() {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<Login />);
  });
  roots.push(root);
  return root;
}

function getByRole(root: Root, role: string, name?: string): TestInstance {
  const match = root.container.queryAll(
    instance =>
      instance.props.accessibilityRole === role &&
      (name === undefined || instance.props.accessibilityLabel === name || getTextContent(instance) === name),
    { includeSelf: true },
  )[0];

  if (!match) throw new Error(`Expected an element with accessibility role "${role}" and name "${name}".`);
  return match;
}

function getByText(root: Root, text: string): TestInstance {
  const match = root.container.queryAll(
    instance => instance.type === 'Text' && getTextContent(instance) === text,
    { includeSelf: true },
  )[0];

  if (!match) throw new Error(`Expected text "${text}" to be rendered.`);
  return match;
}

function getByType(root: Root, type: string): TestInstance {
  const match = root.container.queryAll(instance => instance.type === type, { includeSelf: true })[0];
  if (!match) throw new Error(`Expected a "${type}" element to be rendered.`);
  return match;
}

function getTextContent(instance: TestInstance): string {
  return instance.children
    .map(child => (typeof child === 'string' ? child : getTextContent(child)))
    .join('');
}

describe('login error modal accessibility and interaction', () => {
  beforeEach(() => {
    testState.dismissKeyboard.mockReset();
    testState.signIn.mockReset();
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
  });

  it('offers a discreet password recovery link under the password field', async () => {
    const root = await renderLogin();

    const link = getByRole(root, 'link', 'Esqueci a senha');
    expect(link).toBeTruthy();
    expect(getByText(root, 'Esqueci a senha')).toBeTruthy();
  });

  it('announces invalid credentials accessibly and closes from its action', async () => {
    testState.signIn.mockRejectedValue(new ApiError('Invalid credentials', 401));
    const root = await renderLogin();
    const inputs = root.container.queryAll(instance => instance.type === 'TextInput');

    await act(async () => {
      inputs[0].props.onChangeText?.('invalid@example.invalid');
      inputs[1].props.onChangeText?.('not-a-real-password');
    });

    await act(async () => {
      getByRole(root, 'button', 'Entrar').props.onPress?.();
      await Promise.resolve();
    });

    const alert = getByRole(root, 'alert');
    const title = getByText(root, 'E-mail ou senha incorretos');
    const dismissButton = getByRole(root, 'button', 'Entendi');
    const decorativeIcon = getByText(root, '!');

    expect(getByType(root, 'Modal').props.visible).toBe(true);
    expect(alert.props.accessibilityViewIsModal).toBe(true);
    expect(alert.props.importantForAccessibility).toBe('yes');
    expect(title.props.accessibilityLiveRegion).toBe('assertive');
    expect(getByText(root, 'Confira seus dados e tente novamente.')).toBeTruthy();
    expect(dismissButton).toBeTruthy();
    expect(decorativeIcon.parent?.props.accessibilityElementsHidden).toBe(true);
    expect(decorativeIcon.parent?.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(testState.dismissKeyboard).toHaveBeenCalledOnce();
    expect(testState.signIn).toHaveBeenCalledOnce();
    expect(testState.signIn).toHaveBeenCalledWith('invalid@example.invalid', 'not-a-real-password');

    await act(async () => {
      dismissButton.props.onPress?.();
    });

    expect(getByType(root, 'Modal').props.visible).toBe(false);
    expect(root.container.queryAll(instance => instance.props.accessibilityRole === 'alert')).toHaveLength(0);
  });

  it('closes the modal when Android requests that it close', async () => {
    const root = await renderLogin();
    await act(async () => {
      getByRole(root, 'button', 'Entrar').props.onPress?.();
    });

    const modal = getByType(root, 'Modal');
    expect(modal.props.visible).toBe(true);

    await act(async () => {
      modal.props.onRequestClose?.();
    });

    expect(getByType(root, 'Modal').props.visible).toBe(false);
    expect(root.container.queryAll(instance => instance.props.accessibilityRole === 'alert')).toHaveLength(0);
  });
});
