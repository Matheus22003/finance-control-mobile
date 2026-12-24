import { Link, Redirect } from 'expo-router';
import { useRef, useState, type ComponentProps } from 'react';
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
import { isValidEmail } from '@/core/auth/registration-validation';
import { requestPasswordRecovery } from '@/core/auth/mobile-auth-api';
import { PASSWORD_RECOVERY_SENT_MESSAGE, passwordRecoveryErrorMessage } from '@/core/auth/password-recovery';
import { palette, radius } from '@/constants/Colors';

export default function ForgotPassword() {
  const colors = palette[useColorScheme() ?? 'light'];
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // Trava por ref: o toque duplo chega antes do re-render que desabilita o botão, então o estado
  // sozinho não impede dois envios. A ref barra o segundo toque ainda na mesma passagem.
  const sendingRef = useRef(false);
  const [sent, setSent] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const { accessToken, isRestoring } = useAuth();

  // Mesmo padrão de login e cadastro: quem já tem sessão não vê o formulário de recuperação
  // (nem dispara o pedido com Authorization).
  if (isRestoring) return null;
  if (accessToken) return <Redirect href="/" />;

  function updateEmail(value: string) {
    setEmail(value);
    setEmailError(null);
    setFormError(null);
  }

  async function submit() {
    if (sendingRef.current) return;
    setFormError(null);
    const normalizedEmail = email.trim().toLowerCase();
    if (!isValidEmail(normalizedEmail)) {
      Keyboard.dismiss();
      setEmailError('Informe um e-mail válido.');
      return;
    }
    Keyboard.dismiss();
    setEmailError(null);
    sendingRef.current = true;
    setSubmitting(true);
    try {
      await requestPasswordRecovery(normalizedEmail);
      // Resposta neutra: o app não revela se a conta existe, e não recebe token nem userId.
      setSent(true);
    } catch (error) {
      setFormError(passwordRecoveryErrorMessage(error));
    } finally {
      sendingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <Screen avoidKeyboard>
      <View style={styles.brand}>
        <Brand />
      </View>
      {sent ? (
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>Verifique seu e-mail</Text>
          <Text accessibilityRole="status" accessibilityLiveRegion="polite" style={[styles.body, { color: colors.textMuted }]}>
            {PASSWORD_RECOVERY_SENT_MESSAGE}
          </Text>
          <Text style={[styles.body, { color: colors.textMuted }]}>
            A nova senha é criada na página do Finance Control aberta pelo link. Depois é só entrar no app com ela.
          </Text>
          <Link href="/login" asChild>
            <Pressable accessibilityRole="link" accessibilityLabel="Voltar ao login" style={styles.button}>
              <Text style={[styles.buttonText, { color: colors.primary }]}>Voltar ao login</Text>
            </Pressable>
          </Link>
        </View>
      ) : (
        <>
          <View style={styles.heading}>
            <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>Recuperar senha</Text>
            <Text style={[styles.body, { color: colors.textMuted }]}>Informe o e-mail usado na sua conta e enviaremos um link para criar uma nova senha.</Text>
          </View>
          <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            {formError ? (
              <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={[styles.error, { color: colors.danger }]}>
                {formError}
              </Text>
            ) : null}
            <Field
              label="E-mail"
              value={email}
              error={emailError}
              onChangeText={updateEmail}
              autoComplete="email"
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              textContentType="emailAddress"
              returnKeyType="send"
              onSubmitEditing={() => void submit()}
              editable={!submitting}
              colors={colors}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Enviar link"
              accessibilityState={{ disabled: submitting, busy: submitting }}
              disabled={submitting}
              onPress={() => void submit()}
              style={[styles.primaryButton, { backgroundColor: colors.primary }, submitting && styles.disabled]}
            >
              {submitting ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryButtonText}>Enviar link</Text>}
            </Pressable>
            <Link href="/login" asChild>
              <Pressable accessibilityRole="link" accessibilityLabel="Voltar ao login" style={styles.linkButton}>
                <Text style={[styles.linkText, { color: colors.primary }]}>Voltar ao login</Text>
              </Pressable>
            </Link>
          </View>
        </>
      )}
    </Screen>
  );
}

function Field({
  label,
  colors,
  error,
  ...props
}: { label: string; colors: typeof palette.light; error?: string | null } & ComponentProps<typeof TextInput>) {
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: colors.textMuted }]}>{label}</Text>
      <TextInput
        {...props}
        accessibilityLabel={label}
        accessibilityHint={error ?? undefined}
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
  error: { fontFamily: 'Inter_500Medium', fontSize: 14, lineHeight: 20 },
  primaryButton: {
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control,
    marginTop: 4,
  },
  primaryButtonText: { color: '#fff', fontFamily: 'Inter_700Bold', fontSize: 16 },
  button: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: radius.control,
    borderColor: 'transparent',
  },
  buttonText: { fontFamily: 'Inter_700Bold', fontSize: 15 },
  disabled: { opacity: 0.6 },
  linkButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  linkText: { fontFamily: 'Inter_700Bold', fontSize: 14 },
});
