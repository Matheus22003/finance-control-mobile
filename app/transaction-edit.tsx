import { useEffect, useState, type ComponentProps } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Redirect, router, useLocalSearchParams } from 'expo-router';

import { Screen } from '@/components/Screen';
import { DateField } from '@/components/DateField';
import { useColorScheme } from '@/components/useColorScheme';
import {
  convertTransaction,
  getExpense,
  getIncome,
  updateExpense,
  updateIncome,
} from '@/core/api/finance-api';
import { useAuth } from '@/core/auth/auth-context';
import {
  buildTransactionConversionRequest,
  parseTransactionAmount,
  type TransactionKind,
} from '@/core/finance/transaction-edit';
import { brDateToIso, isoDateToBr } from '@/core/finance/date-input';
import { categoryLabel } from '@/core/finance/labels';
import { palette, radius } from '@/constants/Colors';

const categories = ['FOOD', 'TRANSPORT', 'RENT', 'LEISURE', 'HEALTH', 'OTHER'] as const;
const transactionTypes: Array<{ value: TransactionKind; label: string }> = [
  { value: 'expense', label: 'Despesa' },
  { value: 'income', label: 'Receita' },
];

export default function TransactionEdit() {
  const colors = palette[useColorScheme() ?? 'light'];
  const { id, kind } = useLocalSearchParams<{ id: string; kind: TransactionKind }>();
  const sourceKind: TransactionKind = kind === 'expense' ? 'expense' : 'income';
  const { accessToken, isRestoring, authorizedRequest } = useAuth();

  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [category, setCategory] = useState<string>('FOOD');
  const [targetKind, setTargetKind] = useState<TransactionKind>(sourceKind);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setTargetKind(sourceKind);

    if (!id) {
      setLoading(false);
      return;
    }

    setLoading(true);
    void authorizedRequest(token => sourceKind === 'expense'
      ? getExpense(token, id)
      : getIncome(token, id))
      .then(transaction => {
        setDescription(transaction.description);
        setAmount(String(transaction.amount));
        setDate(isoDateToBr(transaction.transactionDate));
        if ('category' in transaction && typeof transaction.category === 'string') {
          setCategory(transaction.category);
        }
      })
      .catch(() => Alert.alert('Não foi possível carregar', 'Tente novamente.'))
      .finally(() => setLoading(false));
  }, [authorizedRequest, id, sourceKind]);

  async function save() {
    const parsedAmount = parseTransactionAmount(amount);
    const transactionDate = brDateToIso(date);
    if (!description.trim() || parsedAmount === null || parsedAmount <= 0 || !transactionDate) {
      Alert.alert('Revise os dados', 'Informe descrição, valor positivo e uma data válida (dd/mm/aaaa).');
      return;
    }

    if (targetKind === 'expense' && !category) {
      Alert.alert('Selecione uma categoria', 'Escolha uma categoria para a despesa.');
      return;
    }

    if (!id || saving) return;

    setSaving(true);
    try {
      if (targetKind === sourceKind) {
        await authorizedRequest(token => sourceKind === 'expense'
          ? updateExpense(token, id, {
            description: description.trim(),
            amount: parsedAmount,
            transactionDate: transactionDate,
            category,
          })
          : updateIncome(token, id, {
            description: description.trim(),
            amount: parsedAmount,
            transactionDate: transactionDate,
          }));
      } else {
        const conversion = buildTransactionConversionRequest(sourceKind, targetKind, {
          description,
          amount: parsedAmount,
          transactionDate: transactionDate,
          category,
        });
        await authorizedRequest(token => convertTransaction(token, id, conversion));
      }

      router.back();
    } catch {
      Alert.alert(
        targetKind === sourceKind ? 'Não foi possível salvar' : 'Não foi possível alterar o tipo',
        'Tente novamente.',
      );
    } finally {
      setSaving(false);
    }
  }

  if (isRestoring) return null;
  if (!accessToken) return <Redirect href="/login" />;

  return (
    <Screen>
      <Pressable onPress={() => router.back()} accessibilityRole="button">
        <Text style={[styles.back, { color: colors.primary }]}>‹ Voltar</Text>
      </Pressable>
      <Text style={[styles.title, { color: colors.text }]}>Editar lançamento</Text>
      {loading ? (
        <ActivityIndicator color={colors.primary} />
      ) : (
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Text style={[styles.label, { color: colors.textMuted }]}>Tipo do lançamento</Text>
          <View style={styles.typeSelector}>
            {transactionTypes.map(option => {
              const selected = targetKind === option.value;
              return (
                <Pressable
                  key={option.value}
                  accessibilityRole="button"
                  accessibilityLabel={option.label}
                  accessibilityState={{ selected, disabled: saving }}
                  disabled={saving}
                  onPress={() => setTargetKind(option.value)}
                  style={[
                    styles.typeOption,
                    { backgroundColor: selected ? colors.primary : colors.surfaceMuted },
                  ]}
                >
                  <Text style={{ color: selected ? '#fff' : colors.text, fontFamily: 'Inter_700Bold' }}>
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Field label="Descrição" value={description} onChangeText={setDescription} colors={colors} />
          <Field
            label="Valor"
            value={amount}
            onChangeText={setAmount}
            keyboardType="decimal-pad"
            colors={colors}
          />
          <DateField label="Data" value={date} onChangeText={setDate} colors={colors} editable={!saving} />

          {targetKind === 'expense' ? (
            <>
              <Text style={[styles.label, { color: colors.textMuted }]}>Categoria</Text>
              <View style={styles.categories}>
                {categories.map(value => {
                  const selected = category === value;
                  return (
                    <Pressable
                      key={value}
                      accessibilityRole="button"
                      accessibilityLabel={categoryLabel(value)}
                      accessibilityState={{ selected, disabled: saving }}
                      disabled={saving}
                      onPress={() => setCategory(value)}
                      style={[
                        styles.category,
                        { backgroundColor: selected ? colors.primary : colors.primarySoft },
                      ]}
                    >
                      <Text style={{
                        color: selected ? '#fff' : colors.primary,
                        fontFamily: 'Inter_700Bold',
                        fontSize: 12,
                      }}>
                        {categoryLabel(value)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          ) : null}

          <Pressable
            accessibilityRole="button"
            disabled={saving}
            onPress={() => void save()}
            style={[styles.saveButton, { backgroundColor: colors.primary }, saving && styles.disabled]}
          >
            {saving
              ? <ActivityIndicator color="#fff" />
              : <Text style={styles.saveButtonText}>Salvar alterações</Text>}
          </Pressable>
        </View>
      )}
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
        accessibilityLabel={props.accessibilityLabel ?? label}
        placeholderTextColor={colors.textMuted}
        style={[styles.input, { color: colors.text, borderColor: colors.border }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  back: { fontFamily: 'Inter_700Bold' },
  title: { fontFamily: 'Inter_800ExtraBold', fontSize: 28 },
  card: { borderWidth: 1, borderRadius: radius.card, padding: 18, gap: 14 },
  field: { gap: 6 },
  label: { fontFamily: 'Inter_700Bold', fontSize: 13 },
  input: { minHeight: 48, borderWidth: 1, borderRadius: radius.control, paddingHorizontal: 12 },
  typeSelector: { flexDirection: 'row', gap: 8 },
  typeOption: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control,
  },
  categories: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  category: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: radius.pill },
  saveButton: {
    minHeight: 50,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control,
  },
  saveButtonText: { color: '#fff', fontFamily: 'Inter_700Bold' },
  disabled: { opacity: 0.6 },
});
