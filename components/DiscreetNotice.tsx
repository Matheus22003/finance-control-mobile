import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useColorScheme } from '@/components/useColorScheme';
import { palette, radius } from '@/constants/Colors';

/** Tempo que o aviso discreto fica na tela antes de sumir sozinho. */
export const DISCREET_NOTICE_MS = 6000;
/** Distância base do aviso até a borda inferior, acima da barra de abas do app. */
const NOTICE_BOTTOM = 132;

type DiscreetNoticeContent = { title: string; message: string };
type NoticeContextValue = { show: (title: string, message: string) => void };

/** Fora do provedor (testes isolados): nada a mostrar. */
const detachedNotice: NoticeContextValue = { show: () => undefined };

const NoticeContext = createContext<NoticeContextValue>(detachedNotice);

/** Abre um aviso discreto no rodapé da tela atual (sobrevive à troca de rota). */
export function useDiscreetNotice(): NoticeContextValue {
  return useContext(NoticeContext);
}

/**
 * Aviso discreto e NÃO bloqueante do design system (faixa flutuante no rodapé) para quando a
 * ação já deu certo, como "Salvo no aparelho" / "Alteração guardada no aparelho": não usa
 * Modal, não pede OK, não ocupa espaço no layout (position absolute, fora do fluxo da tela),
 * deixa os toques passarem para o conteúdo (box-none no host e no cartão; só o botão Fechar
 * recebe toque), some sozinho depois de DISCREET_NOTICE_MS e é anunciado ao leitor de tela em
 * voz educada (accessibilityLiveRegion="polite"), sem roubar o foco. Fica no layout raiz para
 * sobreviver a router.replace('/finances') e router.back().
 */
export function NoticeProvider({ children, durationMs = DISCREET_NOTICE_MS }: { children?: ReactNode; durationMs?: number }) {
  const colors = palette[useColorScheme() ?? 'light'];
  const insets = useSafeAreaInsets();
  const [notice, setNotice] = useState<DiscreetNoticeContent | null>(null);

  const show = useCallback((title: string, message: string) => {
    setNotice({ title, message });
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), durationMs);
    return () => clearTimeout(timer);
  }, [notice, durationMs]);

  const value = useMemo(() => ({ show }), [show]);

  return (
    <NoticeContext.Provider value={value}>
      <View style={styles.root}>
        {children}
        {notice ? (
          <View pointerEvents="box-none" testID="aviso-discreto" style={[styles.host, { bottom: NOTICE_BOTTOM + insets.bottom }]}>
            <View
              pointerEvents="box-none"
              accessibilityLiveRegion="polite"
              style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
            >
              <View
                pointerEvents="none"
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[styles.icon, { backgroundColor: colors.primarySoft }]}
              >
                <Text style={[styles.iconText, { color: colors.primary }]}>✓</Text>
              </View>
              <View pointerEvents="none" style={styles.texts}>
                <Text style={[styles.title, { color: colors.text }]}>{notice.title}</Text>
                <Text style={[styles.message, { color: colors.textMuted }]}>{notice.message}</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Fechar aviso"
                hitSlop={8}
                onPress={() => setNotice(null)}
                style={styles.close}
              >
                <Text style={[styles.closeText, { color: colors.primary }]}>Fechar</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>
    </NoticeContext.Provider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // Flutua por cima do conteúdo, acima da barra de abas do app, sem empurrar nada da tela.
  // O bottom fixo sai do estilo e vai para o host somado à área segura inferior (gestos/notch).
  host: { position: 'absolute', left: 16, right: 16, alignItems: 'center' },
  card: {
    width: '100%',
    maxWidth: 420,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderRadius: radius.component,
    elevation: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.16,
    shadowRadius: 16,
  },
  icon: { width: 28, height: 28, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  iconText: { fontFamily: 'Inter_800ExtraBold', fontSize: 15 },
  texts: { flex: 1, gap: 2 },
  title: { fontFamily: 'Inter_700Bold', fontSize: 14 },
  message: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19 },
  close: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  closeText: { fontFamily: 'Inter_700Bold', fontSize: 13 },
});
