import { useCallback, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { useColorScheme } from '@/components/useColorScheme';
import { palette, radius } from '@/constants/Colors';

export type NoticeKind = 'error' | 'info';

export type NoticeContent = {
  title: string;
  message: string;
  kind: NoticeKind;
};

/**
 * Diálogo de aviso do design system (mesmo cartão, tipografia e botão do ConfirmDialog e do
 * modal de feedback do login) para erros e validações que precisam de ciência da pessoa.
 * Substitui o diálogo nativo do sistema em todo o app. Um único botão fecha.
 */
export function NoticeDialog({ notice, onClose }: { notice: NoticeContent | null; onClose: () => void }) {
  const colors = palette[useColorScheme() ?? 'light'];
  if (!notice) return null;
  const error = notice.kind === 'error';
  const icon = notice.kind === 'info' ? 'i' : '!';
  const iconBackground = error ? colors.danger : colors.primarySoft;
  const iconColor = error ? colors.onPrimary : colors.primary;

  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View
          accessibilityRole="alert"
          accessibilityViewIsModal
          importantForAccessibility="yes"
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.icon, { backgroundColor: iconBackground }]}
          >
            <Text style={[styles.iconText, { color: iconColor }]}>{icon}</Text>
          </View>
          <Text accessibilityLiveRegion="assertive" style={[styles.title, { color: colors.text }]}>{notice.title}</Text>
          <Text style={[styles.message, { color: colors.textMuted }]}>{notice.message}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Entendi"
            onPress={onClose}
            style={[styles.button, { backgroundColor: colors.primary }]}
          >
            <Text style={[styles.buttonText, { color: colors.onPrimary }]}>Entendi</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

/**
 * Estado do diálogo de aviso de uma tela: `show(titulo, mensagem, tipo?)` abre o cartão e
 * `close` fecha. Devolve [aviso atual, show, close] para renderizar <NoticeDialog />.
 */
export function useNoticeDialog(): [NoticeContent | null, (title: string, message: string, kind?: NoticeKind) => void, () => void] {
  const [notice, setNotice] = useState<NoticeContent | null>(null);
  const show = useCallback((title: string, message: string, kind: NoticeKind = 'error') => {
    setNotice({ title, message, kind });
  }, []);
  const close = useCallback(() => setNotice(null), []);
  return [notice, show, close];
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 32,
    backgroundColor: 'rgba(8, 17, 31, 0.62)',
  },
  card: {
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
  icon: { width: 52, height: 52, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  iconText: { fontFamily: 'Inter_800ExtraBold', fontSize: 26 },
  title: { fontFamily: 'Inter_800ExtraBold', fontSize: 20, lineHeight: 26, textAlign: 'center' },
  message: { fontFamily: 'Inter_400Regular', fontSize: 15, lineHeight: 22, textAlign: 'center' },
  button: {
    width: '100%',
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
    borderRadius: radius.control,
  },
  buttonText: { fontFamily: 'Inter_700Bold', fontSize: 15 },
});
