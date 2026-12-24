import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { useColorScheme } from '@/components/useColorScheme';
import { isoDateToBr } from '@/core/finance/date-input';
import { categoryLabel } from '@/core/finance/labels';
import type { ConflictChoice, EditableSnapshot, OfflineConflict } from '@/core/offline/types';
import { palette, radius } from '@/constants/Colors';

const money = (value: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);

export type ConflictDialogProps = {
  visible: boolean;
  /** 'remove': a remoção foi recusada porque o lançamento mudou; 'edit': a alteração foi recusada. */
  operation: 'edit' | 'remove';
  conflict: OfflineConflict | null;
  onChoose: (choice: ConflictChoice) => Promise<void> | void;
  onClose: () => void;
};

/**
 * Mostra lado a lado o que está neste celular e o que está no servidor quando um lançamento
 * mudou em outro aparelho, e deixa a pessoa escolher o que manter.
 */
export function ConflictDialog({ visible, operation, conflict, onChoose, onClose }: ConflictDialogProps) {
  const colors = palette[useColorScheme() ?? 'light'];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setBusy(false);
      setError(null);
    }
  }, [visible, conflict?.itemId]);

  if (!visible || !conflict) return null;

  async function choose(choice: ConflictChoice) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onChoose(choice);
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : 'Não foi possível concluir agora. Tente novamente.');
    } finally {
      setBusy(false);
    }
  }

  const isDelete = operation === 'remove';
  const expense = Boolean(conflict.local.category ?? conflict.server.category);

  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={() => { if (!busy) onClose(); }}>
      <View style={styles.backdrop}>
        <View accessibilityViewIsModal importantForAccessibility="yes" style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
            {isDelete ? 'Remoção em conflito' : 'Alteração em conflito'}
          </Text>
          <Text style={[styles.message, { color: colors.textMuted }]}>
            {isDelete
              ? 'Este lançamento mudou em outro aparelho depois que você abriu a lista. Compare as versões e escolha o que fazer.'
              : 'Este lançamento mudou em outro aparelho depois que você o abriu. Compare as duas versões e escolha o que manter.'}
          </Text>

          <View style={styles.columns}>
            <SnapshotCard title={isDelete ? 'Você quer remover' : 'Neste celular'} side="local" snapshot={conflict.local} expense={expense} colors={colors} />
            <SnapshotCard title="No servidor" side="server" snapshot={conflict.server} expense={expense} colors={colors} />
          </View>

          {error ? <Text style={[styles.error, { color: colors.danger }]}>{error}</Text> : null}

          {isDelete ? (
            <>
              <ActionButton label="Remover mesmo assim" hint="Apaga a versão que está no servidor." disabled={busy} primary colors={colors} onPress={() => void choose({ type: 'use-local' })} />
              <ActionButton label="Manter o do servidor" hint="Cancela a remoção; o lançamento continua na lista." disabled={busy} colors={colors} onPress={() => void choose({ type: 'use-server' })} />
            </>
          ) : (
            <>
              <ActionButton label="Manter o do celular" hint="Substitui a versão do servidor pela sua." disabled={busy} primary colors={colors} onPress={() => void choose({ type: 'use-local' })} />
              <ActionButton label="Manter os dois" hint="A versão do celular vira um lançamento novo; a do servidor fica como está." disabled={busy} colors={colors} onPress={() => void choose({ type: 'keep-both' })} />
              <ActionButton label="Ficar com o do servidor" hint="Descarta a alteração feita neste celular." disabled={busy} colors={colors} onPress={() => void choose({ type: 'use-server' })} />
            </>
          )}
          {busy ? <ActivityIndicator color={colors.primary} /> : null}
          <Pressable accessibilityRole="button" accessibilityLabel="Decidir depois" disabled={busy} onPress={onClose} style={styles.later}>
            <Text style={[styles.laterText, { color: colors.textMuted }]}>Decidir depois</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function SnapshotCard({ title, side, snapshot, expense, colors }: {
  title: string;
  side: 'local' | 'server';
  snapshot: EditableSnapshot;
  expense: boolean;
  colors: typeof palette.light;
}) {
  return (
    <View
      accessibilityLabel={`Versão ${side === 'local' ? 'do celular' : 'do servidor'}: ${snapshot.description}, ${money(snapshot.amount)}, ${isoDateToBr(snapshot.transactionDate)}${expense ? `, ${categoryLabel(snapshot.category ?? 'OTHER')}` : ''}`}
      style={[styles.column, { backgroundColor: side === 'local' ? colors.primarySoft : colors.surfaceMuted, borderColor: colors.border }]}
    >
      <Text style={[styles.columnTitle, { color: colors.textMuted }]}>{title}</Text>
      <Text style={[styles.columnDescription, { color: colors.text }]}>{snapshot.description}</Text>
      <Text style={[styles.columnValue, { color: colors.text }]}>{money(snapshot.amount)}</Text>
      <Text style={[styles.columnMeta, { color: colors.textMuted }]}>{isoDateToBr(snapshot.transactionDate)}</Text>
      {expense ? <Text style={[styles.columnMeta, { color: colors.textMuted }]}>{categoryLabel(snapshot.category ?? 'OTHER')}</Text> : null}
    </View>
  );
}

function ActionButton({ label, hint, disabled, primary, colors, onPress }: {
  label: string;
  hint: string;
  disabled: boolean;
  primary?: boolean;
  colors: typeof palette.light;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      disabled={disabled}
      onPress={onPress}
      style={[styles.action, primary
        ? { backgroundColor: colors.primary, borderColor: colors.primary }
        : { backgroundColor: colors.surface, borderColor: colors.borderStrong }, disabled && styles.disabled]}
    >
      <Text style={[styles.actionText, { color: primary ? colors.onPrimary : colors.text }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20, paddingVertical: 28, backgroundColor: 'rgba(8, 17, 31, 0.62)' },
  card: { width: '100%', maxWidth: 420, gap: 10, padding: 20, borderWidth: 1, borderRadius: radius.card, elevation: 16, shadowColor: '#000', shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.18, shadowRadius: 22 },
  title: { fontFamily: 'Inter_800ExtraBold', fontSize: 20, lineHeight: 26 },
  message: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20 },
  columns: { flexDirection: 'row', gap: 8, marginVertical: 4 },
  column: { flex: 1, gap: 3, padding: 12, borderWidth: 1, borderRadius: radius.component },
  columnTitle: { fontFamily: 'Inter_700Bold', fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.4 },
  columnDescription: { fontFamily: 'Inter_700Bold', fontSize: 14, lineHeight: 19 },
  columnValue: { fontFamily: 'Inter_800ExtraBold', fontSize: 16 },
  columnMeta: { fontFamily: 'Inter_400Regular', fontSize: 12 },
  error: { fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 18 },
  action: { minHeight: 46, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: radius.control, paddingHorizontal: 12 },
  actionText: { fontFamily: 'Inter_700Bold', fontSize: 14 },
  disabled: { opacity: 0.6 },
  later: { alignItems: 'center', justifyContent: 'center', minHeight: 38 },
  laterText: { fontFamily: 'Inter_700Bold', fontSize: 13 },
});
