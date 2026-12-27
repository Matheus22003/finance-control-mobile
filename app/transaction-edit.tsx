import { useEffect, useRef, useState, type ComponentProps } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Redirect, router, useLocalSearchParams } from 'expo-router';

import { ConflictDialog } from '@/components/ConflictDialog';
import { useDiscreetNotice } from '@/components/DiscreetNotice';
import { NoticeDialog, useNoticeDialog } from '@/components/NoticeDialog';
import { OfflineNotice, useOfflineGate } from '@/components/OfflineNotice';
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
import { OfflineSubmitError, useOffline } from '@/core/offline/context';
import { needsNetworkNotice, useLocalData } from '@/core/offline/local-data-context';
import { isConflictItem } from '@/core/offline/view';
import type { ConflictChoice, OfflineConflict } from '@/core/offline/types';
import { palette, radius } from '@/constants/Colors';

const categories = ['FOOD', 'TRANSPORT', 'RENT', 'LEISURE', 'HEALTH', 'OTHER'] as const;
const transactionTypes: Array<{ value: TransactionKind; label: string }> = [
  { value: 'expense', label: 'Despesa' },
  { value: 'income', label: 'Receita' },
];

// B2: na sessão local (aberta sem internet) trocar o tipo do lançamento precisa da rede; fica desligado com aviso honesto.
// Editar o mesmo tipo continua a passar pela fila offline de lançamentos.
export const READ_ONLY_CONVERSION_TEXT = 'Sem internet: trocar o tipo do lançamento precisa da rede para isto.';

export default function TransactionEdit() {
  const colors = palette[useColorScheme() ?? 'light'];
  const { id, kind } = useLocalSearchParams<{ id: string; kind: TransactionKind }>();
  const sourceKind: TransactionKind = kind === 'expense' ? 'expense' : 'income';
  const { accessToken, isRestoring, authorizedRequest } = useAuth();
  const offline = useOffline();
  // B2: sessão local = dados guardados; trocar despesa por receita (ou o contrário) fica desligado.
  const localOnly = useLocalData().stale;
  const queuedItem = offline.items.find(item => (item.op === 'create' ? item.id === id : item.serverId === id));
  const queuedId = queuedItem?.id;
  const localItem = queuedItem && queuedItem.op === 'create' ? queuedItem : null;
  const itemsRef = useRef(offline.items);
  itemsRef.current = offline.items;
  const operationOf = (op: 'update' | 'delete'): 'edit' | 'remove' => (op === 'delete' ? 'remove' : 'edit');

  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [category, setCategory] = useState<string>('FOOD');
  const [targetKind, setTargetKind] = useState<TransactionKind>(sourceKind);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadedUpdatedAt, setLoadedUpdatedAt] = useState<string | undefined>(undefined);
  const [conflict, setConflict] = useState<{ itemId: string; operation: 'edit' | 'remove'; conflict: OfflineConflict } | null>(null);
  const prefilled = useRef(false);
  const dirty = useRef(false);
  const announcedConflict = useRef<string | null>(null);
  const [notice, showNotice, closeNotice] = useNoticeDialog();
  const discreetNotice = useDiscreetNotice();
  // Trocar o tipo depende do servidor: sem conexão (ou na sessão local) o aviso fica no próprio cartão OfflineNotice, sem pop-up.
  const [offlineAction, blockOffline] = useOfflineGate(!offline.online || localOnly);
  const conversionBlocked = !offline.online || localOnly;

  function touchDescription(value: string) { dirty.current = true; setDescription(value); }
  function touchAmount(value: string) { dirty.current = true; setAmount(value); }
  function touchDate(value: string) { dirty.current = true; setDate(value); }

  useEffect(() => {
    setTargetKind(sourceKind);

    if (!id) {
      setLoading(false);
      return;
    }

    // A pessoa já começou a mexer no formulário: nada de recarregar por cima do que ela digitou.
    if (dirty.current) {
      setLoading(false);
      return;
    }

    // Lançamento que só existe neste celular: edita o conteúdo guardado, sem rede.
    if (localItem) {
      if (!prefilled.current) {
        prefilled.current = true;
        setDescription(localItem.payload.description);
        setAmount(String(localItem.payload.amount));
        setDate(isoDateToBr(localItem.payload.transactionDate));
        if (localItem.payload.category) setCategory(localItem.payload.category);
      }
      setLoading(false);
      return;
    }

    if (id.startsWith('local:')) {
      // O id local não existe mais na fila: o lançamento já foi enviado ao servidor com outro id.
      setLoading(false);
      // Já está no servidor: aviso discreto (sobrevive ao voltar para Finanças) e retorna.
      discreetNotice.show('Este lançamento já foi enviado', 'Ele saiu do modo offline e já está no servidor. Volte para Finanças e edite por lá.');
      router.back();
      return;
    }

    // Já existe uma edição ou remoção deste lançamento esperando na fila: parte dela, sem rede.
    if (queuedItem && queuedItem.op !== 'create') {
      const pending = queuedItem;
      if (pending.errorKind === 'conflict' && pending.conflict) {
        prefilled.current = true;
        if ('payload' in pending) {
          setDescription(pending.payload.description);
          setAmount(String(pending.payload.amount));
          setDate(isoDateToBr(pending.payload.transactionDate));
          if (pending.payload.category) setCategory(pending.payload.category);
        } else {
          const local = pending.conflict.local;
          setDescription(local.description);
          setAmount(String(local.amount));
          setDate(isoDateToBr(local.transactionDate));
          if (local.category) setCategory(local.category);
        }
        if (announcedConflict.current !== pending.id) {
          announcedConflict.current = pending.id;
          setConflict({ itemId: pending.id, operation: operationOf(pending.op), conflict: pending.conflict });
        }
        setLoading(false);
        return;
      }
      if (prefilled.current) {
        setLoading(false);
        return;
      }
      if (pending.op === 'update') {
        // Edição ainda não enviada: mostra o conteúdo novo que está guardado no aparelho.
        prefilled.current = true;
        setDescription(pending.payload.description);
        setAmount(String(pending.payload.amount));
        setDate(isoDateToBr(pending.payload.transactionDate));
        if (pending.payload.category) setCategory(pending.payload.category);
        setLoading(false);
        return;
      }
    }

    setLoading(true);
    void authorizedRequest(token => sourceKind === 'expense'
      ? getExpense(token, id)
      : getIncome(token, id))
      .then(transaction => {
        prefilled.current = true;
        setDescription(transaction.description);
        setAmount(String(transaction.amount));
        setDate(isoDateToBr(transaction.transactionDate));
        setLoadedUpdatedAt(transaction.updatedAt);
        if ('category' in transaction && typeof transaction.category === 'string') {
          setCategory(transaction.category);
        }
      })
      .catch(() => showNotice('Não foi possível carregar', 'Tente novamente.'))
      .finally(() => setLoading(false));
  }, [authorizedRequest, discreetNotice, id, showNotice, sourceKind, queuedId]);

  async function save() {
    const parsedAmount = parseTransactionAmount(amount);
    const transactionDate = brDateToIso(date);
    if (!description.trim() || parsedAmount === null || parsedAmount <= 0 || !transactionDate) {
      showNotice('Revise os dados', 'Informe descrição, valor positivo e uma data válida (dd/mm/aaaa).');
      return;
    }

    if (targetKind === 'expense' && !category) {
      showNotice('Selecione uma categoria', 'Escolha uma categoria para a despesa.');
      return;
    }

    if (!id || saving) return;

    setSaving(true);
    try {
      if (targetKind === sourceKind) {
        // Editar despesa/receita simples passa pela fila: com rede envia na hora com o updatedAt
        // conhecido (e detecta se outro aparelho mudou); sem rede guarda para enviar depois.
        // Lançamento que só existe no celular é editado no próprio item da fila de criação.
        const payload = sourceKind === 'expense'
          ? { description: description.trim(), amount: parsedAmount, transactionDate, category }
          : { description: description.trim(), amount: parsedAmount, transactionDate };
        if (localItem) {
          if (localItem.status === 'sending') {
            showNotice('Não foi possível salvar', 'Este lançamento está sendo enviado agora. Espere um instante e tente de novo.');
            return;
          }
          const localResult = await offline.submitUpdate(sourceKind, id, payload);
          if (localResult.status === 'queued') {
            discreetNotice.show('Alteração guardada no aparelho', 'O lançamento ainda não foi enviado ao servidor. A versão atualizada será enviada sozinha quando a conexão voltar.');
          }
          router.back();
          return;
        }
        if (id.startsWith('local:')) {
          // O lançamento sai sozinho da fila ao ser enviado; o id local deixa de existir.
          discreetNotice.show('Este lançamento já foi enviado', 'Ele saiu do modo offline e já está no servidor. Volte para Finanças e edite por lá.');
          return;
        }
        const knownUpdatedAt = queuedItem && queuedItem.op === 'update' && queuedItem.expectedUpdatedAt ? queuedItem.expectedUpdatedAt : loadedUpdatedAt;
        const result = await offline.submitUpdate(sourceKind, id, payload, knownUpdatedAt);
        if (result.status === 'conflict') {
          setConflict({ itemId: result.itemId, operation: 'edit', conflict: result.conflict });
          return;
        }
        if (result.status === 'queued') {
          discreetNotice.show('Alteração guardada no aparelho', 'Sem conexão com o servidor agora. A mudança já aparece nas suas finanças e será enviada sozinha quando a conexão voltar.');
        }
        router.back();
      } else {
        // Trocar despesa por receita (ou o contrário) depende do servidor e fica fora do modo offline.
        if (localOnly) {
          // B2: a sessão local não tem servidor; avisar que precisa da rede, sem culpar o servidor.
          showNotice('Sem internet', needsNetworkNotice('trocar o tipo do lançamento'), 'info');
          return;
        }
        if (!offline.online) {
          blockOffline('alterar o tipo do lançamento');
          return;
        }
        const conversion = buildTransactionConversionRequest(sourceKind, targetKind, {
          description,
          amount: parsedAmount,
          transactionDate: transactionDate,
          category,
        });
        await authorizedRequest(token => convertTransaction(token, id, conversion));
        router.back();
      }
    } catch (error) {
      const offlineMessage = error instanceof OfflineSubmitError ? error.message : null;
      showNotice(
        targetKind === sourceKind ? 'Não foi possível salvar' : 'Não foi possível alterar o tipo',
        offlineMessage ?? 'Tente novamente.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function chooseResolution(choice: ConflictChoice) {
    if (!conflict) return;
    const result = await offline.resolveConflict(conflict.itemId, choice);
    if (result === 'failed') {
      // O servidor mudou de novo entre a comparação e a escolha: o item já traz o novo estado atual.
      const updated = itemsRef.current.find(item => item.id === conflict.itemId);
      if (updated && isConflictItem(updated)) {
        setConflict({ itemId: updated.id, operation: operationOf(updated.op), conflict: updated.conflict });
      }
      return;
    }
    setConflict(null);
    router.back();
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
                  accessibilityState={{ selected, disabled: saving || (conversionBlocked && !selected) }}
                  disabled={saving || (conversionBlocked && !selected)}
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

          <Field label="Descrição" value={description} onChangeText={touchDescription} colors={colors} />
          <Field
            label="Valor"
            value={amount}
            onChangeText={touchAmount}
            keyboardType="decimal-pad"
            colors={colors}
          />
          <DateField label="Data" value={date} onChangeText={touchDate} colors={colors} editable={!saving} />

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
                      onPress={() => { dirty.current = true; setCategory(value); }}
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

          {offlineAction ? <OfflineNotice message={offlineAction} /> : null}
          {localOnly ? <Text style={[styles.label, { color: colors.warning }]}>{`${READ_ONLY_CONVERSION_TEXT} ${needsNetworkNotice('trocar o tipo do lançamento')}`}</Text> : null}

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
      <NoticeDialog notice={notice} onClose={closeNotice} />
      <ConflictDialog
        visible={conflict !== null}
        operation={conflict?.operation ?? 'edit'}
        conflict={conflict?.conflict ?? null}
        onChoose={chooseResolution}
        onClose={() => setConflict(null)}
      />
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
