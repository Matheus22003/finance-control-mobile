import { useEffect, useState, type PropsWithChildren, type ReactElement, type ReactNode } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import type { RefreshControlProps, ScrollViewProps } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { StaleDataBadge } from '@/components/StaleDataBadge';
import { useColorScheme } from '@/components/useColorScheme';
import { palette } from '@/constants/Colors';

/** Respiro fixo do rodapé antes do inset de baixo do sistema (que é somado em cima deste). */
const FOOTER_PADDING_BOTTOM = 12;

/**
 * Item 16: no modo gestual o Android entrega `insets.bottom = 0` — a barra de gestos não chega à
 * app como inset de sistema, é uma zona que intercepta toques por cima do conteúdo (no M30, a
 * moldura [0,2214][1080,2340]). Sem piso próprio, o rodapé não sobe e o botão fica debaixo dela.
 * Este piso é a altura da barra num aparelho comum (48 dp); quando o sistema entrega mais (modo de
 * 3 botões), manda o inset. Fica desligado com o teclado aberto: aí quem manda é o teclado, e somar
 * o piso abriria folga a dobrar entre o botão e as teclas.
 */
const ANDROID_MIN_FOOTER_INSET = 48;

/** Diz se o teclado está aberto: com ele aberto, o piso do rodapé fica desligado. */
function useKeyboardVisible(enabled: boolean): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const shown = Keyboard.addListener('keyboardDidShow', () => setVisible(true));
    const hidden = Keyboard.addListener('keyboardDidHide', () => setVisible(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, [enabled]);
  return enabled && visible;
}

type ScreenProps = PropsWithChildren<{
  refreshControl?: ReactElement<RefreshControlProps>;
  avoidKeyboard?: boolean;
  keyboardShouldPersistTaps?: ScrollViewProps['keyboardShouldPersistTaps'];
  keyboardDismissMode?: ScrollViewProps['keyboardDismissMode'];
  /** Ação fixa no rodapé, fora da área que rola: com avoidKeyboard ela fica logo acima do teclado. */
  footer?: ReactNode;
  /**
   * Camada sobreposta à tela (posição absoluta, `pointerEvents="box-none"`): irmã do ScrollView,
   * fora do que rola e fora do fluxo do conteúdo. Abrir ou fechar não mexe em nada do que está por
   * baixo (o layout e o scroll ficam como estão).
   */
  overlay?: ReactNode;
}>;

export function Screen({
  children,
  refreshControl,
  avoidKeyboard = false,
  keyboardShouldPersistTaps = 'handled',
  keyboardDismissMode = 'none',
  footer,
  overlay,
}: ScreenProps) {
  const colors = palette[useColorScheme() ?? 'light'];
  const insets = useSafeAreaInsets();
  // O piso só interessa no Android e só com rodapé; em iOS o inset já cobre a home indicator.
  const androidFooter = footer != null && Platform.OS === 'android';
  const keyboardVisible = useKeyboardVisible(androidFooter);
  const footerInset = androidFooter && !keyboardVisible ? Math.max(insets.bottom, ANDROID_MIN_FOOTER_INSET) : insets.bottom;

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.canvas }]} edges={['top']}>
      <KeyboardAvoidingView
        style={styles.keyboardAvoiding}
        behavior={avoidKeyboard ? (Platform.OS === 'ios' ? 'padding' : 'height') : undefined}
      >
        <ScrollView
          refreshControl={refreshControl}
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps={keyboardShouldPersistTaps}
          keyboardDismissMode={keyboardDismissMode}
        >
          <View style={styles.content}>
            {/* Item 14 (C2): o selo de dados desatualizados aparece no topo de todas as telas, sem tocar em nada. */}
            <StaleDataBadge />
            {children}
          </View>
        </ScrollView>
        {footer != null ? (
          // Item 16: o rodapé soma o inset de baixo para o botão ficar inteiro acima da barra do
          // sistema nos dois modos de navegação (3 botões e gestual). Na tela, `edges={['top']}`
          // segue só para o topo: as telas sem rodapé não mudam.
          <View style={[styles.footer, { paddingBottom: FOOTER_PADDING_BOTTOM + footerInset }]}>{footer}</View>
        ) : null}
        {/* Camada sobreposta: fora do ScrollView, não entra no layout nem no que rola. */}
        {overlay ?? null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  keyboardAvoiding: { flex: 1 },
  scroll: { flexGrow: 1 },
  content: { flexGrow: 1, padding: 20, gap: 16 },
  footer: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: FOOTER_PADDING_BOTTOM },
});
