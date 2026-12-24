import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { useOffline } from '@/core/offline/context';
import { palette, radius } from '@/constants/Colors';
import { useColorScheme } from './useColorScheme';

type OfflineNoticeProps = {
  /** O que esta tela precisa de internet para fazer (frase curta, em minúsculas). */
  message: string;
  /** Refaz a carga da tela (inclui a checagem de conexão). Sem isso, só verifica a conexão. */
  onRetry?: () => void | Promise<void>;
};

/**
 * Aviso de tela sem conexão com o servidor, no mesmo padrão de card/botões do ConfirmDialog.
 * Use quando a tela não consegue cumprir a função principal offline; o botão verifica a conexão.
 */
export function OfflineNotice({ message, onRetry }: OfflineNoticeProps) {
  const colors = palette[useColorScheme() ?? 'light'];
  const offline = useOffline();
  const [checking, setChecking] = useState(false);

  async function verify() {
    if (checking) return;
    setChecking(true);
    try {
      if (onRetry) await onRetry();
      else await offline.refreshOnline().catch(() => false);
    } finally {
      setChecking(false);
    }
  }

  return (
    <View
      accessibilityRole="alert"
      style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      <View style={styles.heading}>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.dot, { backgroundColor: colors.primarySoft }]}
        >
          <Text style={[styles.dotText, { color: colors.primary }]}>!</Text>
        </View>
        <Text style={[styles.title, { color: colors.text }]}>Sem conexão com o servidor</Text>
      </View>
      <Text style={[styles.message, { color: colors.textMuted }]}>
        {`${message.charAt(0).toUpperCase()}${message.slice(1)} precisa de internet. Conecte-se e tente novamente.`}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Verificar conexão"
        disabled={checking}
        accessibilityState={{ disabled: checking }}
        onPress={() => void verify()}
        style={[styles.button, { borderColor: colors.borderStrong, backgroundColor: colors.surface }, checking && styles.disabled]}
      >
        {checking ? (
          <ActivityIndicator color={colors.primary} />
        ) : (
          <Text style={[styles.buttonText, { color: colors.primary }]}>Verificar conexão</Text>
        )}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: radius.component, padding: 16, gap: 10 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dot: { width: 28, height: 28, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  dotText: { fontFamily: 'Inter_800ExtraBold', fontSize: 16 },
  title: { fontFamily: 'Inter_700Bold', fontSize: 16, flexShrink: 1 },
  message: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19 },
  button: { minHeight: 44, borderWidth: 1, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  buttonText: { fontFamily: 'Inter_700Bold', fontSize: 14 },
  disabled: { opacity: 0.6 },
});

/**
 * "Bloqueio offline" disparado por um toque numa ação que depende do servidor (ex.: enviar um
 * convite sem internet): guarda a frase da ação para a tela mostrar no próprio OfflineNotice,
 * com o mesmo cartão e o botão "Verificar conexão". Nunca abre Modal nem pop-up nativo.
 * Devolve [frase da ação ou null, bloquear]; zera sozinho quando a conexão volta.
 */
export function useOfflineGate(active: boolean): [string | null, (action: string) => void] {
  const [action, setAction] = useState<string | null>(null);
  useEffect(() => {
    if (!active) setAction(null);
  }, [active]);
  const block = useCallback((next: string) => setAction(next), []);
  return [active ? action : null, block];
}
