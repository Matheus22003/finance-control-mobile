import { useState } from 'react';
import { ActivityIndicator, Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Redirect, router } from 'expo-router';

import { NoticeDialog, useNoticeDialog } from '@/components/NoticeDialog';
import { Screen } from '@/components/Screen';
import { DateField } from '@/components/DateField';
import { useColorScheme } from '@/components/useColorScheme';
import { useAuth } from '@/core/auth/auth-context';
import { OfflineSubmitError, useOffline } from '@/core/offline/context';
import { palette, radius } from '@/constants/Colors';
import { brDateToIso, todayBr } from '@/core/finance/date-input';
import { categoryLabel } from '@/core/finance/labels';

const categories = ['FOOD', 'TRANSPORT', 'RENT', 'LEISURE', 'HEALTH', 'OTHER'];

export default function Create() {
  const colors = palette[useColorScheme() ?? 'light'];
  const { accessToken, isRestoring } = useAuth();
  const offline = useOffline();
  const [kind, setKind] = useState<'Despesa' | 'Receita'>('Despesa');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('FOOD');
  const [date, setDate] = useState(todayBr);
  const [saving, setSaving] = useState(false);
  const [notice, showNotice, closeNotice] = useNoticeDialog();

  async function save() {
    // Fecha o teclado ao salvar: o aviso de validação ou de erro aparece inteiro, sem teclado por cima.
    Keyboard.dismiss();
    const parsedAmount = Number(amount.replace(',', '.'));
    const transactionDate = brDateToIso(date);
    if (!description.trim() || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      showNotice('Revise o lançamento', 'Informe uma descrição e um valor maior que zero.');
      return;
    }
    if (!transactionDate) {
      showNotice('Revise a data', 'Informe uma data válida no formato dd/mm/aaaa.');
      return;
    }
    setSaving(true);
    try {
      const resource = kind === 'Receita' ? 'income' : 'expense';
      const payload = kind === 'Receita'
        ? { description: description.trim(), amount: parsedAmount, transactionDate }
        : { description: description.trim(), amount: parsedAmount, transactionDate, category };
      await offline.submitCreate(resource, payload);
      // U6-3 (iii): quando o lançamento fica na fila, quem explica é o cartão de Pendências, que já
      // nasce na tela seguinte com o motivo real (sem conexão, erro do servidor, espera de nova
      // tentativa) e é persistente. A faixa «Salvo no aparelho» era desenhada na mesma faixa do
      // cartão e tapava-o durante 6 s — e dizia «sem conexão» mesmo quando o servidor tinha
      // respondido com erro. Fica só o cartão: um aviso verdadeiro em vez de dois, um deles por cima.
      router.replace('/finances');
    } catch (error) {
      const message = error instanceof OfflineSubmitError ? error.message : 'O lançamento não foi criado. Tente novamente.';
      showNotice('Não foi possível salvar', message);
    } finally { setSaving(false); }
  }

  if (isRestoring) return null;
  if (!accessToken) return <Redirect href="/login" />;

  // UX-001: "Salvar lançamento" fica fixo no rodapé do Screen, fora da área que rola. Com avoidKeyboard o
  // rodapé sobe junto com o teclado (janela redimensionada ou não), então o botão nunca fica atrás das teclas.
  return <Screen avoidKeyboard keyboardShouldPersistTaps="always" footer={<Pressable accessibilityRole="button" accessibilityLabel="Salvar lançamento" disabled={saving} onPress={() => void save()} style={[styles.save, { backgroundColor: colors.primary }, saving && styles.disabled]}>{saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.saveText}>Salvar lançamento</Text>}</Pressable>}><Pressable onPress={() => router.back()}><Text style={{ fontFamily: 'Inter_700Bold', color: colors.primary }}>‹ Voltar</Text></Pressable><Text style={[styles.title, { color: colors.text }]}>Novo lançamento</Text><View style={[styles.sheet, { backgroundColor: colors.surface, borderColor: colors.border }]}><View style={styles.types}>{(['Despesa', 'Receita'] as const).map(value => <Pressable key={value} accessibilityRole="button" accessibilityLabel={value} accessibilityState={{ selected: kind === value }} onPress={() => setKind(value)} style={[styles.type, { backgroundColor: kind === value ? colors.primary : colors.surfaceMuted }]}><Text style={{ fontFamily: 'Inter_700Bold', color: kind === value ? '#fff' : colors.text }}>{value}</Text></Pressable>)}</View><Field label="Valor" value={amount} onChangeText={setAmount} placeholder="0,00" keyboardType="decimal-pad" colors={colors} /><Field label="Descrição" value={description} onChangeText={setDescription} placeholder="Ex.: Mercado da semana" colors={colors} /><DateField label="Data" value={date} onChangeText={setDate} colors={colors} editable={!saving} />{kind === 'Despesa' ? <><Text style={[styles.label, { color: colors.textMuted }]}>Categoria</Text><View style={styles.categories}>{categories.map(value => <Pressable key={value} accessibilityRole="button" accessibilityLabel={categoryLabel(value)} accessibilityState={{ selected: category === value }} onPress={() => setCategory(value)} style={[styles.category, { backgroundColor: category === value ? colors.primary : colors.primarySoft }]}><Text style={{ fontFamily: 'Inter_700Bold', fontSize: 12, color: category === value ? '#fff' : colors.primary }}>{categoryLabel(value)}</Text></Pressable>)}</View></> : null}</View><NoticeDialog notice={notice} onClose={closeNotice} /></Screen>;
}
function Field({ label, colors, ...props }: { label: string; colors: typeof palette.light } & React.ComponentProps<typeof TextInput>) { return <View style={{ gap: 6 }}><Text style={[styles.label, { color: colors.textMuted }]}>{label}</Text><TextInput {...props} accessibilityLabel={props.accessibilityLabel ?? label} placeholderTextColor={colors.textMuted} style={[styles.input, { borderColor: colors.border, color: colors.text }]} /></View>; }
const styles = StyleSheet.create({ title: { fontFamily: 'Inter_800ExtraBold', fontSize: 28, letterSpacing: -.8 }, sheet: { borderWidth: 1, borderRadius: radius.card, gap: 16, padding: 18 }, types: { flexDirection: 'row', gap: 8 }, type: { flex: 1, minHeight: 42, alignItems: 'center', justifyContent: 'center', borderRadius: radius.control }, label: { fontFamily: 'Inter_700Bold', fontSize: 13 }, input: { minHeight: 50, borderWidth: 1, borderRadius: radius.control, paddingHorizontal: 14, fontFamily: 'Inter_400Regular', fontSize: 16 }, categories: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, category: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 8 }, save: { minHeight: 52, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center', marginTop: 4 }, saveText: { color: '#fff', fontFamily: 'Inter_700Bold', fontSize: 16 }, disabled: { opacity: .6 } });
