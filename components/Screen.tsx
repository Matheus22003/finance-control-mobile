import type { PropsWithChildren, ReactElement, ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import type { RefreshControlProps, ScrollViewProps } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useColorScheme } from '@/components/useColorScheme';
import { palette } from '@/constants/Colors';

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
        {footer != null ? <View style={styles.footer}>{footer}</View> : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  keyboardAvoiding: { flex: 1 },
  scroll: { flexGrow: 1 },
  content: { flexGrow: 1, padding: 20, gap: 16 },
  footer: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 12 },
});
