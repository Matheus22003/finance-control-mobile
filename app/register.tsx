import { Link, Redirect } from 'expo-router';
import { useState, type ComponentProps } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Brand } from '@/components/Brand';
import { Screen } from '@/components/Screen';
import { useColorScheme } from '@/components/useColorScheme';
import { useAuth } from '@/core/auth/auth-context';
import { ApiError } from '@/core/api/request';
import { registerMobileAccount, resendMobileConfirmation } from '@/core/auth/mobile-auth-api';
import { validateRegistration, type RegistrationField } from '@/core/auth/registration-validation';
import { useOffline } from '@/core/offline/context';
import { OFFLINE_TITLE, offlineGuidance } from '@/core/offline/messages';
import { palette, radius } from '@/constants/Colors';

export default function Register() {
  const colors = palette[useColorScheme() ?? 'light'];
  const { accessToken, isRestoring } = useAuth();
  const offline = useOffline();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirmation, setPasswordConfirmation] = useState('');
  const [registrationEmail, setRegistrationEmail] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<RegistrationField, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  if (isRestoring) return null;
  if (accessToken) return <Redirect href="/" />;

  function clearFieldError(field: RegistrationField) {
    setFieldErrors(current => {
      if (!current[field]) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
    setFormError(null);
    setStatusMessage(null);
  }

  function handlePasswordChange(value: string) {
    setPassword(value);
    setFieldErrors(current => {
      const confirmationErrorCleared = Boolean(
        current.passwordConfirmation && value === passwordConfirmation,
      );
      if (!current.password && !confirmationErrorCleared) return current;

      const next = { ...current };
      delete next.password;
      if (confirmationErrorCleared) delete next.passwordConfirmation;
      return next;
    });
    setFormError(null);
    setStatusMessage(null);
  }

  async function submit() {
    const normalizedName = displayName.trim();
    const normalizedEmail = email.trim().toLowerCase();
    setFormError(null);
    setStatusMessage(null);
    const errors = validateRegistration({ displayName, email, password, passwordConfirmation });
    setFieldErrors(errors);

    if (Object.keys(errors).length > 0) {
      Keyboard.dismiss();
      return;
    }

    Keyboard.dismiss();
    setSubmitting(true);
    try {
      const online = !offline.offline || (await offline.refreshOnline().catch(() => false));
      if (!online) {
        setFormError(offlineGuidance('criar sua conta'));
        return;
      }
      const response = await registerMobileAccount({
        displayName: normalizedName,
        email: normalizedEmail,
        password,
      });
      setRegistrationEmail(response.email);
      setEmail(response.email);
      setPassword('');
      setPasswordConfirmation('');
    } catch (error) {
      setFormError(getRegistrationErrorMessage(error));
    } finally {
      setSubmitting(false);
    }
  }

  async function resendConfirmation() {
    if (!registrationEmail) return;
    setFormError(null);
    setStatusMessage(null);
    setResending(true);
    try {
      const online = !offline.offline || (await offline.refreshOnline().catch(() => false));
      if (!online) {
        setFormError(offlineGuidance('reenviar o e-mail de confirmação'));
        return;
      }
      await resendMobileConfirmation(registrationEmail);
      setStatusMessage('Se houver uma conta pendente para esse e-mail, enviaremos um novo link.');
    } catch (error) {
      setFormError(getResendErrorMessage(error));
    } finally {
      setResending(false);
    }
  }

  return (
    <Screen>
      <View style={styles.brand}>
        <Brand />
      </View>
      {registrationEmail ? (
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>Próximos passos</Text>
          <Text style={[styles.body, { color: colors.textMuted }]}>Se este endereço puder ser cadastrado, você receberá instruções por e-mail.</Text>
          <Text style={[styles.body, { color: colors.textMuted }]}>Se já tiver uma conta, você pode entrar diretamente.</Text>
          {statusMessage ? (
            <Text accessibilityRole="status" accessibilityLiveRegion="polite" style={[styles.status, { color: colors.positive }]}>
              {statusMessage}
            </Text>
          ) : null}
          {formError ? (
            <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={[styles.error, { color: colors.danger }]}>
              {formError}
            </Text>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reenviar e-mail de confirmação"
            disabled={resending}
            onPress={() => void resendConfirmation()}
            style={[styles.secondaryButton, { borderColor: colors.borderStrong }, resending && styles.disabled]}
          >
            {resending ? <ActivityIndicator color={colors.primary} /> : <Text style={[styles.secondaryButtonText, { color: colors.primary }]}>Reenviar e-mail</Text>}
          </Pressable>
          <Link href="/login" asChild>
            <Pressable accessibilityRole="link" accessibilityLabel="Voltar ao login" style={styles.linkButton}>
              <Text style={[styles.linkText, { color: colors.primary }]}>Voltar ao login</Text>
            </Pressable>
          </Link>
        </View>
      ) : (
        <>
          <View style={styles.heading}>
            <Text style={[styles.title, { color: colors.text }]}>Crie sua conta</Text>
            <Text style={[styles.body, { color: colors.textMuted }]}>Cadastre-se para organizar suas finanças em todos os seus dispositivos.</Text>
            {offline.offline ? (
              <Text accessibilityRole="alert" style={[styles.offline, { color: colors.warning }]}>
                {`${OFFLINE_TITLE}. Para criar sua conta, conecte-se à internet e tente novamente.`}
              </Text>
            ) : null}
          </View>
          <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            {formError ? (
              <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={[styles.error, { color: colors.danger }]}>
                {formError}
              </Text>
            ) : null}
            <Field
              label="Nome"
              value={displayName}
              error={fieldErrors.displayName}
              onChangeText={value => { setDisplayName(value); clearFieldError('displayName'); }}
              autoComplete="name"
              autoCapitalize="words"
              colors={colors}
            />
            <Field
              label="E-mail"
              value={email}
              error={fieldErrors.email}
              onChangeText={value => { setEmail(value); clearFieldError('email'); }}
              autoComplete="email"
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              colors={colors}
            />
            <Field
              label="Senha"
              value={password}
              error={fieldErrors.password}
              onChangeText={handlePasswordChange}
              autoComplete="new-password"
              secureTextEntry
              hint="Use pelo menos 8 caracteres, com maiúscula, minúscula, número e símbolo."
              colors={colors}
            />
            <Text
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[styles.hint, { color: colors.textMuted }]}
            >
              Use pelo menos 8 caracteres, com maiúscula, minúscula, número e símbolo.
            </Text>
            <Field
              label="Confirme a senha"
              value={passwordConfirmation}
              error={fieldErrors.passwordConfirmation}
              onChangeText={value => { setPasswordConfirmation(value); clearFieldError('passwordConfirmation'); }}
              autoComplete="new-password"
              secureTextEntry
              colors={colors}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Criar conta"
              disabled={submitting}
              onPress={() => void submit()}
              style={[styles.button, { backgroundColor: colors.primary }, submitting && styles.disabled]}
            >
              {submitting ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>Criar conta</Text>}
            </Pressable>
            <View style={styles.loginPrompt}>
              <Text style={[styles.body, { color: colors.textMuted }]}>Já tem uma conta?</Text>
              <Link href="/login" asChild>
                <Pressable accessibilityRole="link" accessibilityLabel="Entrar" style={styles.inlineLinkButton}>
                  <Text style={[styles.linkText, { color: colors.primary }]}>Entrar</Text>
                </Pressable>
              </Link>
            </View>
          </View>
        </>
      )}
    </Screen>
  );
}

function getRegistrationErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 400) return 'O cadastro foi recusado. Confira nome, e-mail e os requisitos da senha.';
    if (error.status === 429) return 'Muitas tentativas. Aguarde um pouco e tente novamente.';
    if (error.status === 408) return error.message;
  }
  return 'Não foi possível criar sua conta agora. Tente novamente.';
}

function getResendErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 429) {
    return 'Muitas tentativas. Aguarde um pouco e tente novamente.';
  }
  return 'Não foi possível reenviar agora. Tente novamente.';
}

function Field({
  label,
  colors,
  error,
  hint,
  ...props
}: { label: string; colors: typeof palette.light; error?: string; hint?: string } & ComponentProps<typeof TextInput>) {
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: colors.textMuted }]}>{label}</Text>
      <TextInput
        {...props}
        accessibilityLabel={label}
        accessibilityHint={error ?? hint}
        placeholderTextColor={colors.textMuted}
        style={[styles.input, { color: colors.text, borderColor: colors.border }]}
      />
      {error ? (
        <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={[styles.error, { color: colors.danger }]}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  brand: { marginTop: 44 },
  heading: { gap: 8 },
  title: { fontFamily: 'Inter_800ExtraBold', fontSize: 28, letterSpacing: -0.8 },
  body: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 21 },
  offline: { fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 19 },
  card: { borderWidth: 1, borderRadius: radius.card, gap: 14, padding: 20 },
  field: { gap: 7 },
  label: { fontFamily: 'Inter_700Bold', fontSize: 13 },
  input: {
    borderWidth: 1,
    borderRadius: radius.control,
    minHeight: 50,
    paddingHorizontal: 14,
    fontFamily: 'Inter_400Regular',
    fontSize: 16,
  },
  hint: { fontFamily: 'Inter_400Regular', fontSize: 12, lineHeight: 18, marginTop: -7 },
  error: { fontFamily: 'Inter_500Medium', fontSize: 14, lineHeight: 20 },
  status: { fontFamily: 'Inter_500Medium', fontSize: 14, lineHeight: 20 },
  button: {
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control,
    marginTop: 4,
  },
  buttonText: { color: '#fff', fontFamily: 'Inter_700Bold', fontSize: 16 },
  secondaryButton: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: radius.control,
  },
  secondaryButtonText: { fontFamily: 'Inter_700Bold', fontSize: 15 },
  disabled: { opacity: 0.6 },
  loginPrompt: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  linkButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  inlineLinkButton: { minHeight: 44, justifyContent: 'center' },
  linkText: { fontFamily: 'Inter_700Bold', fontSize: 14 },
});
