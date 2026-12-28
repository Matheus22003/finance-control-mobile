import { Link, Redirect } from 'expo-router';
import { useState, type ComponentProps } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Modal,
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
import { getLoginFeedback, type LoginFeedback } from '@/core/auth/login-feedback';
import { useOffline } from '@/core/offline/context';
import { usePendingSharedPdf } from '@/core/share/pending-pdf-context';
import { OFFLINE_TITLE, offlineGuidance } from '@/core/offline/messages';
import { palette, radius } from '@/constants/Colors';

export default function Login() {
  const colors = palette[useColorScheme() ?? 'light'];
  const { accessToken, isRestoring, signIn } = useAuth();
  const offline = useOffline();
  const shared = usePendingSharedPdf();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<LoginFeedback | null>(null);

  if (isRestoring) return null;
  // Com um PDF recebido pelo compartilhamento à espera (ou a recusa dele), depois do login o app
  // retoma a importação em vez de mandar o utilizador caçar o arquivo.
  if (accessToken) return <Redirect href={shared.pending || shared.notice ? '/import-pdf' : '/'} />;

  function updateEmail(value: string) {
    setEmail(value);
    setFeedback(null);
  }

  function updatePassword(value: string) {
    setPassword(value);
    setFeedback(null);
  }

  async function submit() {
    if (!email.trim() || !password) {
      Keyboard.dismiss();
      setFeedback({
        title: 'Campos obrigatórios',
        message: 'Preencha seu e-mail e sua senha para entrar.',
      });
      return;
    }
    setFeedback(null);
    setSubmitting(true);
    try {
      if (offline.offline && !(await offline.refreshOnline().catch(() => false))) {
        Keyboard.dismiss();
        setFeedback({ title: OFFLINE_TITLE, message: offlineGuidance('entrar na sua conta') });
        return;
      }
      await signIn(email, password);
    } catch (error) {
      Keyboard.dismiss();
      setFeedback(getLoginFeedback(error));
    } finally {
      setSubmitting(false);
    }
  }

  function dismissFeedback() {
    setFeedback(null);
  }

  return (
    <Screen>
      <View style={styles.brand}>
        <Brand />
      </View>
      <View style={styles.heading}>
        <Text style={[styles.title, { color: colors.text }]}>Bem-vindo de volta</Text>
        <Text style={[styles.muted, { color: colors.textMuted }]}>Entre para ver seu Finance Control.</Text>
        {offline.offline ? (
          <Text accessibilityRole="alert" style={[styles.offline, { color: colors.warning }]}>
            Sem conexão com o servidor. Entre quando estiver com internet.
          </Text>
        ) : null}
      </View>
      <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <Field
          label="E-mail"
          value={email}
          onChangeText={updateEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          colors={colors}
        />
        <Field
          label="Senha"
          value={password}
          onChangeText={updatePassword}
          secureTextEntry
          colors={colors}
        />
        <Link href="/forgot-password" asChild>
          <Pressable accessibilityRole="link" accessibilityLabel="Esqueci a senha" style={styles.forgotLink}>
            <Text style={[styles.forgotLinkText, { color: colors.primary }]}>Esqueci a senha</Text>
          </Pressable>
        </Link>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Entrar"
          disabled={submitting}
          onPress={() => void submit()}
          style={[styles.button, { backgroundColor: colors.primary }, submitting && styles.disabled]}
        >
          {submitting ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>Entrar</Text>}
        </Pressable>
      </View>
      <Text style={[styles.security, { color: colors.textMuted }]}>
        Sua sessão é protegida pelo armazenamento seguro do dispositivo.
      </Text>
      <View style={styles.signupPrompt}>
        <Text style={[styles.security, { color: colors.textMuted }]}>Ainda não tem uma conta?</Text>
        <Link href="/register" asChild>
          <Pressable accessibilityRole="link" accessibilityLabel="Criar conta" style={styles.signupLink}>
            <Text style={[styles.signupLinkText, { color: colors.primary }]}>Criar conta</Text>
          </Pressable>
        </Link>
      </View>
      <Modal
        visible={feedback !== null}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={dismissFeedback}
      >
        <View style={styles.modalBackdrop}>
          <View style={StyleSheet.absoluteFill} />
          {feedback ? (
            <View
              accessibilityRole="alert"
              accessibilityViewIsModal
              importantForAccessibility="yes"
              style={[styles.modalCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
            >
              <View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[styles.modalIcon, { backgroundColor: colors.danger }]}
              >
                <Text style={styles.modalIconText}>!</Text>
              </View>
              <Text accessibilityLiveRegion="assertive" style={[styles.modalTitle, { color: colors.text }]}>
                {feedback.title}
              </Text>
              <Text style={[styles.modalMessage, { color: colors.textMuted }]}>{feedback.message}</Text>
              <Pressable
                accessibilityRole="button"
                onPress={dismissFeedback}
                style={[styles.modalButton, { backgroundColor: colors.primary }]}
              >
                <Text style={styles.modalButtonText}>Entendi</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </Modal>
    </Screen>
  );
}

function Field({
  label,
  colors,
  ...props
}: { label: string; colors: typeof palette.light } & ComponentProps<typeof TextInput>) {
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: colors.textMuted }]}>{label}</Text>
      <TextInput
        {...props}
        placeholderTextColor={colors.textMuted}
        style={[styles.input, { color: colors.text, borderColor: colors.border }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  brand: { marginTop: 44 },
  heading: { gap: 8 },
  title: { fontFamily: 'Inter_800ExtraBold', fontSize: 30, letterSpacing: -1 },
  muted: { fontFamily: 'Inter_400Regular', fontSize: 15 },
  offline: { fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 19 },
  card: { borderWidth: 1, borderRadius: radius.card, gap: 16, padding: 20 },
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
  button: {
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control,
    marginTop: 4,
  },
  buttonText: { color: '#fff', fontFamily: 'Inter_700Bold', fontSize: 16 },
  disabled: { opacity: 0.6 },
  security: {
    fontFamily: 'Inter_400Regular',
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
  },
  signupPrompt: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: -8 },
  signupLink: { minHeight: 44, justifyContent: 'center' },
  signupLinkText: { fontFamily: 'Inter_700Bold', fontSize: 13 },
  forgotLink: { minHeight: 44, alignSelf: 'flex-end', justifyContent: 'center', marginTop: -6 },
  forgotLinkText: { fontFamily: 'Inter_700Bold', fontSize: 13 },
  modalBackdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 32,
    backgroundColor: 'rgba(8, 17, 31, 0.62)',
  },
  modalCard: {
    width: '100%',
    maxWidth: 380,
    alignItems: 'center',
    gap: 14,
    padding: 24,
    borderWidth: 1,
    borderRadius: radius.card,
    elevation: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.18,
    shadowRadius: 22,
  },
  modalIcon: { width: 52, height: 52, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  modalIconText: { color: '#fff', fontFamily: 'Inter_800ExtraBold', fontSize: 26 },
  modalTitle: { fontFamily: 'Inter_800ExtraBold', fontSize: 20, lineHeight: 26, textAlign: 'center' },
  modalMessage: { fontFamily: 'Inter_400Regular', fontSize: 15, lineHeight: 22, textAlign: 'center' },
  modalButton: {
    width: '100%',
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
    borderRadius: radius.control,
  },
  modalButtonText: { color: '#fff', fontFamily: 'Inter_700Bold', fontSize: 15 },
});
