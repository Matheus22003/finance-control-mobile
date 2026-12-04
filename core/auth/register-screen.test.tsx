import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

const testState = vi.hoisted(() => ({
  accessToken: null as string | null,
  dismissKeyboard: vi.fn(),
  isRestoring: false,
  register: vi.fn(),
  resend: vi.fn(),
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
  Redirect: () => null,
}));
vi.mock('@/components/Brand', () => ({ Brand: () => null }));
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return { Screen: ({ children }: { children?: ReactNode }) => React.createElement('Screen', null, children) };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({ accessToken: testState.accessToken, isRestoring: testState.isRestoring }),
}));
vi.mock('@/core/auth/mobile-auth-api', () => ({
  registerMobileAccount: testState.register,
  resendMobileConfirmation: testState.resend,
}));

import { ApiError } from '@/core/api/request';
import Register from '@/app/register';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

async function renderRegister() {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<Register />);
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

function getByLabel(root: Root, label: string): TestInstance {
  const match = root.container.queryAll(
    instance => instance.type === 'TextInput' && instance.props.accessibilityLabel === label,
    { includeSelf: true },
  )[0];
  if (!match) throw new Error(`Expected an input labeled "${label}".`);
  return match;
}

function getTextContent(instance: TestInstance): string {
  return instance.children
    .map(child => (typeof child === 'string' ? child : getTextContent(child)))
    .join('');
}

async function fillForm(root: Root, values = {
  name: 'Taylor Example',
  email: 'taylor@example.invalid',
  password: 'ExamplePassword123!',
  confirmation: 'ExamplePassword123!',
}) {
  await act(async () => {
    getByLabel(root, 'Nome').props.onChangeText?.(values.name);
    getByLabel(root, 'E-mail').props.onChangeText?.(values.email);
    getByLabel(root, 'Senha').props.onChangeText?.(values.password);
    getByLabel(root, 'Confirme a senha').props.onChangeText?.(values.confirmation);
  });
}

async function submitForm(root: Root) {
  await act(async () => {
    getByRole(root, 'button', 'Criar conta').props.onPress?.();
    await Promise.resolve();
  });
}

describe('mobile account registration screen', () => {
  beforeEach(() => {
    testState.accessToken = null;
    testState.isRestoring = false;
    testState.dismissKeyboard.mockReset();
    testState.register.mockReset();
    testState.resend.mockReset();
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
  });

  it('keeps the visible password hint accessible through the field only', async () => {
    const root = await renderRegister();
    const hintText = 'Use pelo menos 8 caracteres, com maiúscula, minúscula, número e símbolo.';
    const hint = getByText(root, hintText);

    expect(hint.props.accessibilityElementsHidden).toBe(true);
    expect(hint.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(getByLabel(root, 'Senha').props.accessibilityHint).toBe(hintText);
  });

  it('shows accessible email and confirmation errors without sending', async () => {
    const root = await renderRegister();
    await fillForm(root, {
      name: 'Taylor Example',
      email: 'invalid-email',
      password: 'short',
      confirmation: 'different',
    });

    await submitForm(root);
    expect(getByRole(root, 'alert')).toBeTruthy();
    expect(getByText(root, 'Informe um e-mail válido.')).toBeTruthy();
    expect(getByLabel(root, 'E-mail').props.accessibilityHint).toBe('Informe um e-mail válido.');
    expect(testState.register).not.toHaveBeenCalled();

    await act(async () => {
      getByLabel(root, 'E-mail').props.onChangeText?.('taylor@example.invalid');
    });
    await submitForm(root);
    expect(getByText(root, 'A senha deve ter pelo menos 8 caracteres.')).toBeTruthy();
    expect(testState.register).not.toHaveBeenCalled();

    await fillForm(root, {
      name: 'Taylor Example',
      email: 'taylor@example.invalid',
      password: 'ExamplePassword123!',
      confirmation: 'DifferentPassword123!',
    });
    await submitForm(root);
    expect(getByText(root, 'As senhas precisam ser iguais.')).toBeTruthy();
    expect(getByLabel(root, 'Confirme a senha').props.accessibilityHint).toBe('As senhas precisam ser iguais.');
    expect(testState.register).not.toHaveBeenCalled();
  });

  it.each([
    ['shorter than eight characters', 'Ab1!', 'A senha deve ter pelo menos 8 caracteres.'],
    ['missing uppercase', 'examplepass123!', 'Inclua pelo menos uma letra maiúscula.'],
    ['missing lowercase', 'EXAMPLEPASS123!', 'Inclua pelo menos uma letra minúscula.'],
    ['missing digit', 'ExamplePass!!!', 'Inclua pelo menos um número.'],
    ['missing symbol', 'ExamplePass123', 'Inclua pelo menos um símbolo.'],
  ])('rejects passwords %s accessibly before sending', async (_rule, password, expectedError) => {
    const root = await renderRegister();
    await fillForm(root, {
      name: 'Taylor Example',
      email: 'taylor@example.invalid',
      password,
      confirmation: password,
    });

    await submitForm(root);

    expect(getByText(root, expectedError)).toBeTruthy();
    expect(getByLabel(root, 'Senha').props.accessibilityHint).toBe(expectedError);
    expect(getByRole(root, 'alert', expectedError).props.accessibilityLiveRegion).toBe('assertive');
    expect(testState.register).not.toHaveBeenCalled();
  });

  it('clears a confirmation mismatch when editing the password to match', async () => {
    const root = await renderRegister();
    await fillForm(root, {
      name: 'Taylor Example',
      email: 'taylor@example.invalid',
      password: 'ExamplePassword123!',
      confirmation: 'DifferentPassword123!',
    });

    await submitForm(root);
    expect(getByText(root, 'As senhas precisam ser iguais.')).toBeTruthy();

    await act(async () => {
      getByLabel(root, 'Senha').props.onChangeText?.('DifferentPassword123!');
    });

    expect(() => getByText(root, 'As senhas precisam ser iguais.')).toThrow();
    expect(getByLabel(root, 'Confirme a senha').props.accessibilityHint).toBeUndefined();
    expect(testState.register).not.toHaveBeenCalled();
  });

  it('shows neutral next steps after registration and presents resend', async () => {
    testState.register.mockResolvedValue({ email: 'taylor@example.invalid', message: 'Check your email.' });
    testState.resend.mockResolvedValue(undefined);
    const root = await renderRegister();
    await fillForm(root, {
      name: ' Taylor Example ',
      email: ' TAYLOR@EXAMPLE.INVALID ',
      password: 'ExamplePassword123!',
      confirmation: 'ExamplePassword123!',
    });

    await submitForm(root);

    expect(testState.dismissKeyboard).toHaveBeenCalledOnce();
    expect(testState.register).toHaveBeenCalledWith({
      displayName: 'Taylor Example',
      email: 'taylor@example.invalid',
      password: 'ExamplePassword123!',
    });
    expect(getByText(root, 'Próximos passos')).toBeTruthy();
    expect(getByText(root, 'Se este endereço puder ser cadastrado, você receberá instruções por e-mail.')).toBeTruthy();
    expect(getByText(root, 'Se já tiver uma conta, você pode entrar diretamente.')).toBeTruthy();
    expect(() => getByText(root, 'Enviamos um link de confirmação para taylor@example.invalid.')).toThrow();
    expect(getByRole(root, 'link', 'Voltar ao login')).toBeTruthy();

    await act(async () => {
      getByRole(root, 'button', 'Reenviar e-mail de confirmação').props.onPress?.();
      await Promise.resolve();
    });

    expect(testState.resend).toHaveBeenCalledWith('taylor@example.invalid');
    expect(getByRole(root, 'status')).toBeTruthy();
    expect(getByText(root, 'Se houver uma conta pendente para esse e-mail, enviaremos um novo link.')).toBeTruthy();
  });

  it('shows a generic HTTP 409 error without disclosing account existence', async () => {
    testState.register.mockRejectedValue(new ApiError('Email already registered', 409));
    const root = await renderRegister();
    await fillForm(root);

    await submitForm(root);

    const message = getTextContent(getByRole(root, 'alert'));
    expect(message).toBe('Não foi possível criar sua conta agora. Tente novamente.');
    expect(message).not.toContain('Email already registered');
    expect(getByLabel(root, 'Nome').props.value).toBe('Taylor Example');
    expect(getByLabel(root, 'E-mail').props.value).toBe('taylor@example.invalid');
    expect(getByLabel(root, 'Senha').props.value).toBe('ExamplePassword123!');
  });

  it('announces an HTTP 400 from Identity and keeps the form available for correction', async () => {
    testState.register.mockRejectedValue(new ApiError('One or more validation errors occurred.', 400));
    const root = await renderRegister();
    await fillForm(root);

    await submitForm(root);

    expect(testState.register).toHaveBeenCalledOnce();
    expect(getByRole(root, 'alert', 'O cadastro foi recusado. Confira nome, e-mail e os requisitos da senha.')).toBeTruthy();
    expect(getByLabel(root, 'Nome').props.value).toBe('Taylor Example');
    expect(getByLabel(root, 'E-mail').props.value).toBe('taylor@example.invalid');
    expect(getByLabel(root, 'Senha').props.value).toBe('ExamplePassword123!');
  });

  it('keeps the confirmation screen usable when resend is rate limited', async () => {
    testState.register.mockResolvedValue({ email: 'taylor@example.invalid', message: 'Check your email.' });
    testState.resend.mockRejectedValue(new ApiError('Rate limited', 429));
    const root = await renderRegister();
    await fillForm(root);
    await submitForm(root);

    await act(async () => {
      getByRole(root, 'button', 'Reenviar e-mail de confirmação').props.onPress?.();
      await Promise.resolve();
    });

    expect(getByText(root, 'Muitas tentativas. Aguarde um pouco e tente novamente.')).toBeTruthy();
    expect(getByText(root, 'Se este endereço puder ser cadastrado, você receberá instruções por e-mail.')).toBeTruthy();
  });
});
