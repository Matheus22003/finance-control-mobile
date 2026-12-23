import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { useColorScheme } from '@/components/useColorScheme';
import { palette, radius } from '@/constants/Colors';

type ConfirmDialogProps = {
  visible: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * Confirmation dialog that follows the same card, typography and button pattern
 * as the login feedback modal, so confirmations stay inside the app's design tokens.
 */
export function ConfirmDialog({
  visible,
  title,
  message,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const colors = palette[useColorScheme() ?? 'light'];
  if (!visible) return null;

  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={onCancel}>
      <View style={styles.backdrop}>
        <View
          accessibilityViewIsModal
          importantForAccessibility="yes"
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.icon, { backgroundColor: colors.primarySoft }]}
          >
            <Text style={[styles.iconText, { color: colors.primary }]}>?</Text>
          </View>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{title}</Text>
          <Text style={[styles.message, { color: colors.textMuted }]}>{message}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={confirmLabel}
            onPress={onConfirm}
            style={[styles.primaryButton, { backgroundColor: colors.primary }]}
          >
            <Text style={[styles.primaryButtonText, { color: colors.onPrimary }]}>{confirmLabel}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={cancelLabel}
            onPress={onCancel}
            style={[styles.secondaryButton, { borderColor: colors.borderStrong, backgroundColor: colors.surface }]}
          >
            <Text style={[styles.secondaryButtonText, { color: colors.text }]}>{cancelLabel}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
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
  primaryButton: {
    width: '100%',
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
    borderRadius: radius.control,
  },
  primaryButtonText: { fontFamily: 'Inter_700Bold', fontSize: 15 },
  secondaryButton: {
    width: '100%',
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: radius.control,
  },
  secondaryButtonText: { fontFamily: 'Inter_700Bold', fontSize: 15 },
});
