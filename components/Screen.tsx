import type { PropsWithChildren, ReactElement, ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import type { RefreshControlProps, ScrollViewProps } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { useColorScheme } from '@/components/useColorScheme';
import { palette } from '@/constants/Colors';

/** Respiro fixo do rodapé antes do inset de baixo do sistema (que é somado em cima deste). */
const FOOTER_PADDING_BOTTOM = 12;

type ScreenProps = PropsWithChildren<{
  refreshControl?: ReactElement<RefreshControlProps>;
  avoidKeyboard?: boolean;
  keyboardShouldPersistTaps?: ScrollViewProps['keyboardShouldPersistTaps'];
  keyboardDismissMode?: ScrollViewProps['keyboardDismissMode'];
  /** Ação fixa no rodapé, fora da área que rola: com avoidKeyboard ela fica logo acima do teclado. */
  footer?: ReactNode;
}>;

export function Screen({
  children,
  refreshControl,
  avoidKeyboard = false,
  keyboardShouldPersistTaps = 'handled',
  keyboardDismissMode = 'none',
  footer,
}: ScreenProps) {
  const colors = palette[useColorScheme() ?? 'light'];
  const insets = useSafeAreaInsets();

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
          <View style={styles.content}>{children}</View>
        </ScrollView>
        {footer != null ? (
          // Item 16: o rodapé soma o inset de baixo para o botão ficar inteiro acima da barra do
          // sistema nos dois modos de navegação (3 botões e gestual). Na tela, `edges={['top']}`
          // segue só para o topo: as telas sem rodapé não mudam.
          <View style={[styles.footer, { paddingBottom: FOOTER_PADDING_BOTTOM + insets.bottom }]}>{footer}</View>
        ) : null}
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
