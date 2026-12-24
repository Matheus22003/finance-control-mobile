import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

const testState = vi.hoisted(() => ({
  dismissKeyboard: vi.fn(),
  requestPasswordRecovery: vi.fn(),
}));

vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);

  return {
    ActivityIndicator: host('ActivityIndicator'),
    Keyboard: { dismiss: testState.dismissKeyboard },
    Pressable: host('Pressable'),
    StyleSheet: { create: (styles: Record<string, unknown>) => styles },
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
  };
});

vi.mock('expo-router', () => ({
  Link: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('@/components/Brand', () => ({ Brand: () => null }));
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return { Screen: ({ children }: { children?: ReactNode }) => React.createElement('Screen', null, children) };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/core/auth/mobile-auth-api', () => ({
  requestPasswordRecovery: testState.requestPasswordRecovery,
}));

import { ApiError } from '@/core/api/request';
import { PASSWORD_RECOVERY_SENT_MESSAGE } from '@/core/auth/password-recovery';
import ForgotPassword from '@/app/forgot-password';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

async function renderScreen() {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<ForgotPassword />);
  });
  roots.push(root);
  return root;
}

function getTextContent(instance: TestInstance): string {
  return instance.children
    .map(child => (typeof child === 'string' ? child : getTextContent(child)))
    .join('');
}

function getAllText(root: Root): string {
  return root.container.queryAll(instance => instance.type === 'Text', { includeSelf: true })
    .map(getTextContent)
    .join(' | ');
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

function getByLabel(root: Root, label: string): TestInstance {
  const match = root.container.queryAll(
    instance => instance.type === 'TextInput' && instance.props.accessibilityLabel === label,
    { includeSelf: true },
  )[0];
  if (!match) throw new Error(`Expected an input labeled "${label}".`);
  return match;
}

async function fillEmail(root: Root, value: string) {
  await act(async () => {
    getByLabel(root, 'E-mail').props.onChangeText?.(value);
  });
}

async function pressSend(root: Root) {
  await act(async () => {
    getByRole(root, 'button', 'Enviar link').props.onPress?.();
    await Promise.resolve();
  });
}

describe('mobile password recovery screen', () => {
  beforeEach(() => {
    testState.dismissKeyboard.mockReset();
    testState.requestPasswordRecovery.mockReset();
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
  });

  it('renders the email field with the email keyboard and no autocapitalization', async () => {
    const root = await renderScreen();
    const field = getByLabel(root, 'E-mail');

    expect(field.props.keyboardType).toBe('email-address');
    expect(field.props.autoCapitalize).toBe('none');
    expect(field.props.autoCorrect).toBe(false);
    expect(getAllText(root)).toContain('Recuperar senha');
    expect(getByRole(root, 'button', 'Enviar link')).toBeTruthy();
    expect(getByRole(root, 'link', 'Voltar ao login')).toBeTruthy();
  });

  it('blocks sending and explains when the email is not valid', async () => {
    const root = await renderScreen();
    await fillEmail(root, 'nao-e-email');

    await pressSend(root);

    expect(testState.requestPasswordRecovery).not.toHaveBeenCalled();
    expect(getAllText(root)).toContain('Informe um e-mail válido.');
    expect(getByLabel(root, 'E-mail').props.accessibilityHint).toBe('Informe um e-mail válido.');
  });

  it('sends the trimmed lowercase email once and shows the neutral message', async () => {
    testState.requestPasswordRecovery.mockResolvedValue(undefined);
    const root = await renderScreen();
    await fillEmail(root, '  Taylor@Example.Invalid ');

    await pressSend(root);

    expect(testState.requestPasswordRecovery).toHaveBeenCalledOnce();
    expect(testState.requestPasswordRecovery).toHaveBeenCalledWith('taylor@example.invalid');
    expect(testState.dismissKeyboard).toHaveBeenCalled();

    // A tela troca o formulário pelo texto neutro, igual para conta existente ou não.
    expect(getAllText(root)).toContain('Verifique seu e-mail');
    expect(getAllText(root)).toContain(PASSWORD_RECOVERY_SENT_MESSAGE);
    expect(root.container.queryAll(instance => instance.type === 'TextInput')).toHaveLength(0);
    expect(getByRole(root, 'status')).toBeTruthy();
    expect(getByRole(root, 'link', 'Voltar ao login')).toBeTruthy();
  });

  it('keeps the form with a helpful message when the connection fails', async () => {
    testState.requestPasswordRecovery.mockRejectedValue(new TypeError('Network request failed'));
    const root = await renderScreen();
    await fillEmail(root, 'taylor@example.invalid');

    await pressSend(root);

    expect(getAllText(root)).toContain('Confira sua conexão e tente novamente.');
    expect(getByLabel(root, 'E-mail').props.value).toBe('taylor@example.invalid');
    expect(getByRole(root, 'button', 'Enviar link')).toBeTruthy();
    expect(getAllText(root)).not.toContain('Verifique seu e-mail');
  });

  it('explains rate limiting and unavailable service without revealing the account', async () => {
    testState.requestPasswordRecovery.mockRejectedValueOnce(new ApiError('rate limited', 429));
    const root = await renderScreen();
    await fillEmail(root, 'taylor@example.invalid');

    await pressSend(root);
    expect(getAllText(root)).toContain('Muitas tentativas. Aguarde um pouco e tente novamente.');
    expect(getAllText(root)).not.toContain('taylor@example.invalid');

    testState.requestPasswordRecovery.mockRejectedValueOnce(new ApiError('unavailable', 503));
    await pressSend(root);
    expect(getAllText(root)).toContain('Serviço indisponível. Tente novamente em instantes.');
    expect(getByRole(root, 'button', 'Enviar link')).toBeTruthy();
  });

  it('locks the button while sending so a second tap cannot send twice', async () => {
    let finish!: () => void;
    testState.requestPasswordRecovery.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    const root = await renderScreen();
    await fillEmail(root, 'taylor@example.invalid');

    const button = getByRole(root, 'button', 'Enviar link');
    await act(async () => {
      button.props.onPress?.();
      button.props.onPress?.();
      await Promise.resolve();
    });

    expect(testState.requestPasswordRecovery).toHaveBeenCalledOnce();
    expect(getByRole(root, 'button', 'Enviar link').props.disabled).toBe(true);
    expect(getByRole(root, 'button', 'Enviar link').props.accessibilityState).toMatchObject({ disabled: true, busy: true });

    await act(async () => {
      finish();
      await Promise.resolve();
    });

    expect(getAllText(root)).toContain(PASSWORD_RECOVERY_SENT_MESSAGE);
  });

  it('clears the error as soon as the email is edited', async () => {
    testState.requestPasswordRecovery.mockRejectedValue(new ApiError('rate limited', 429));
    const root = await renderScreen();
    await fillEmail(root, 'taylor@example.invalid');
    await pressSend(root);
    expect(getAllText(root)).toContain('Muitas tentativas.');

    await act(async () => {
      getByLabel(root, 'E-mail').props.onChangeText?.('taylor2@example.invalid');
    });

    expect(getAllText(root)).not.toContain('Muitas tentativas.');
  });
});
