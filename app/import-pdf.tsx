import { useRef, useState, type ComponentProps } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Redirect, router } from 'expo-router';
import { getDocumentAsync } from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { DateField } from '@/components/DateField';
import { OfflineNotice } from '@/components/OfflineNotice';
import { useColorScheme } from '@/components/useColorScheme';
import {
  confirmPdfImport, editImportItem, getPdfImport, PDF_MAX_BYTES, reviewChoices, uploadPdf,
  type ImportChoice, type ImportDecision, type ImportEntry, type ImportItem, type PdfImport, type PdfKind,
} from '@/core/api/pdf-import-api';
import { ApiError } from '@/core/api/request';
import {
  PDF_IMPORT_GENERIC_MESSAGE, PDF_TOO_LARGE_MESSAGE, SHARED_PDF_UNAVAILABLE_MESSAGE, pdfImportCodeMessage,
} from '@/core/api/pdf-import-messages';
import { usePendingSharedPdf } from '@/core/share/pending-pdf-context';
import { useAuth } from '@/core/auth/auth-context';
import { SessionRenewedError } from '@/core/auth/authorized-request';
import { useNotifyRefreshHint } from '@/core/refresh/refresh-context';
import { brDateToIso, isoDateToBr } from '@/core/finance/date-input';
import { money } from '@/core/finance/money';
import { useOffline } from '@/core/offline/context';
import { needsNetworkNotice, useLocalData } from '@/core/offline/local-data-context';
import { offlineGuidance } from '@/core/offline/messages';
import { palette, radius } from '@/constants/Colors';

const pageSize = 15;

// B2: na sessão local (aberta sem internet) importar PDF precisa da rede; tudo fica desligado com aviso honesto.
export const READ_ONLY_IMPORT_PDF_TEXT = 'Sem internet: importar PDF precisa da rede para isto.';
const matchReasons = {
  SAME_DATE_AMOUNT_DESCRIPTION: 'Mesma data, valor e descrição',
  SAME_DATE_AND_AMOUNT: 'Mesma data e valor',
  NEAR_DATE_AMOUNT_DESCRIPTION: 'Data próxima, mesmo valor e descrição',
};

function describeEntry(entry: ImportEntry) {
  return `${entry.kind === 'INCOME' ? 'Receita' : 'Despesa'} · ${money(entry.amountCents / 100)} · ${isoDateToBr(entry.transactionDate)}`;
}

function importError(error: unknown, fallback: string) {
  if (error instanceof SessionRenewedError) return 'Sessão renovada. Toque em Consultar importação e revise antes de continuar.';
  if (!(error instanceof ApiError)) return fallback;
  switch (error.status) {
    case 401: return 'Sua sessão expirou. Entre novamente.';
    case 404: return 'Este rascunho não está mais disponível.';
    case 413: return PDF_TOO_LARGE_MESSAGE;
    case 415: return 'Escolha um arquivo PDF.';
    case 422: return pdfImportCodeMessage(error.code)
      ?? PDF_IMPORT_GENERIC_MESSAGE;
    case 429: return 'Há muitos envios agora. Aguarde alguns instantes e tente novamente.';
    default: return fallback;
  }
}

export default function ImportPdfScreen() {
  const scheme = useColorScheme() ?? 'light';
  const colors = palette[scheme];
  const insets = useSafeAreaInsets();
  const { accessToken, isRestoring, authorizedRequest } = useAuth();
  const notifyRefresh = useNotifyRefreshHint();
  const offline = useOffline();
  // B2: sessão local = dados guardados; importar PDF fica desligado.
  const localOnly = useLocalData().stale;
  const shared = usePendingSharedPdf();
  const needsNetwork = offline.offline || localOnly;
  const networkGuidance = (action: string) => (localOnly ? needsNetworkNotice(action) : offlineGuidance(action));
  const busyRef = useRef(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [kind, setKind] = useState<PdfKind>('STATEMENT');
  const [periodEnd, setPeriodEnd] = useState('');
  const [draft, setDraft] = useState<PdfImport | null>(null);
  const [decisions, setDecisions] = useState(new Map<string, ImportChoice>());
  const [page, setPage] = useState(0);
  const [edit, setEdit] = useState<{ item: ImportItem; description: string; date: string; amount: string } | null>(null);
  const [needsCheck, setNeedsCheck] = useState(false);
  const [pendingChoices, setPendingChoices] = useState<ImportChoice[] | null>(null);

  async function run(label: string, operation: () => Promise<void>, fallback: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(label);
    setError('');
    try {
      await operation();
    } catch (failure) {
      setError(importError(failure, fallback));
    } finally {
      busyRef.current = false;
      setBusy('');
    }
  }

  function accept(next: PdfImport) {
    setDraft(next);
    setNeedsCheck(false);
    setDecisions(previous => new Map(next.items.flatMap(item => {
      const choice = previous.get(item.id);
      return choice?.reviewToken === item.reviewToken ? [[item.id, choice] as const] : [];
    })));
    if (next.status === 'CONFIRMED') notifyRefresh();
  }

  function pick() {
    shared.clearNotice();
    if (needsNetwork) {
      setError(networkGuidance('importar um PDF'));
      return;
    }
    const typed = periodEnd.trim();
    const period = typed ? brDateToIso(typed) ?? '' : '';
    if (typed && !period) {
      setError('Informe uma data válida no formato dd/mm/aaaa.');
      return;
    }
    void run('Lendo o PDF…', async () => {
      const selection = await getDocumentAsync({ type: 'application/pdf', multiple: false, copyToCacheDirectory: true });
      if (selection.canceled) return;
      const asset = selection.assets[0];
      const file = new File(asset.uri);
      let bytes: Uint8Array<ArrayBuffer>;
      try {
        if ((asset.size ?? file.size) > PDF_MAX_BYTES) throw new ApiError('', 413);
        bytes = await file.bytes();
      } finally {
        file.delete();
      }
      const body = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
      setBusy('Enviando e comparando lançamentos…');
      accept(await authorizedRequest(token => uploadPdf(token, body, kind, period)));
    }, 'Não foi possível importar. Confira a conexão e escolha o mesmo PDF para tentar novamente.');
  }

  // PDF recebido pelo compartilhamento do Android: só sai daqui quando o utilizador confirma o
  // tipo (Extrato/Fatura) e toca em importar. O arquivo já está na cache do app; vai pelo mesmo
  // caminho de revisão, conflitos e confirmação do seletor de arquivo.
  function sendShared() {
    if (!shared.pending) return;
    if (needsNetwork) {
      setError(networkGuidance('importar um PDF'));
      return;
    }
    const typed = periodEnd.trim();
    const period = typed ? brDateToIso(typed) ?? '' : '';
    if (typed && !period) {
      setError('Informe uma data válida no formato dd/mm/aaaa.');
      return;
    }
    void run('Lendo o PDF…', async () => {
      let bytes: Uint8Array<ArrayBuffer>;
      try {
        bytes = await shared.readBytes();
      } catch {
        setError(SHARED_PDF_UNAVAILABLE_MESSAGE);
        return;
      }
      const body = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
      setBusy('Enviando e comparando lançamentos…');
      const next = await authorizedRequest(token => uploadPdf(token, body, kind, period));
      await shared.complete();
      accept(next);
    }, 'Não foi possível importar. Confira a conexão e toque em Importar PDF recebido para tentar novamente.');
  }

  function discardShared() {
    setError('');
    void shared.discard();
  }

  // Voltar: se havia um PDF recebido à espera e nada foi importado, ele sai da cache agora.
  function leave() {
    if (shared.pending && !draft) void shared.discard();
    if (typeof router.canGoBack === 'function' && !router.canGoBack()) router.replace('/' as never);
    else router.back();
  }

  function checkDraft() {
    if (!draft) return;
    if (needsNetwork) {
      setError(networkGuidance('consultar a importação'));
      return;
    }
    void run('Consultando importação…', async () => {
      accept(await authorizedRequest(token => getPdfImport(token, draft.id)));
      setEdit(null);
    }, 'Não foi possível conferir o resultado. Tente consultar novamente.');
  }

  function saveEdit() {
    if (!draft || !edit) return;
    if (needsNetwork) {
      setError(networkGuidance('recalcular os conflitos'));
      return;
    }
    const parts = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(edit.amount.trim());
    const cents = parts ? Number(parts[1]) * 100 + Number((parts[2] ?? '').padEnd(2, '0')) : 0;
    const isoDate = brDateToIso(edit.date);
    if (!Number.isSafeInteger(cents) || cents <= 0 || !isoDate || !edit.description.trim()) {
      setError('Informe descrição, data válida (dd/mm/aaaa) e valor positivo com até duas casas decimais.');
      return;
    }
    const entry = { ...edit.item.entry, description: edit.description.trim(), transactionDate: isoDate, amountCents: cents };
    void run('Recalculando conflitos…', async () => {
      try {
        accept(await authorizedRequest(token => editImportItem(token, draft.id, edit.item, entry), { replayOnUnauthorized: false }));
        setEdit(null);
      } catch (failure) {
        if (!(failure instanceof ApiError) || failure instanceof SessionRenewedError
          || failure.status === 409 || failure.status === 408 || failure.status >= 500) {
          setNeedsCheck(true);
        }
        throw failure;
      }
    }, 'O rascunho pode ter mudado. Consulte a importação antes de continuar.');
  }

  function confirm(choices: ImportChoice[]) {
    if (!draft) return;
    if (needsNetwork) {
      setError(networkGuidance('confirmar a importação'));
      return;
    }
    setPendingChoices(choices);
  }

  function cancelConfirm() {
    setPendingChoices(null);
  }

  function acceptConfirm() {
    const choices = pendingChoices;
    setPendingChoices(null);
    if (!draft || !choices) return;
    if (needsNetwork) {
      setError(networkGuidance('confirmar a importação'));
      return;
    }
    void run('Confirmando importação…', async () => {
      try {
        const receipt = await authorizedRequest(token => confirmPdfImport(token, draft.id, choices), { replayOnUnauthorized: false });
        accept({ ...draft, status: 'CONFIRMED', items: [], receipt });
      } catch (failure) {
        if (!(failure instanceof ApiError) || failure instanceof SessionRenewedError
          || failure.status === 409 || failure.status === 408 || failure.status >= 500) {
          setNeedsCheck(true);
        }
        throw failure;
      }
    }, 'Confira o estado da importação antes de tentar confirmar de novo.');
  }

  function decide(item: ImportItem, decision: ImportDecision) {
    setDecisions(previous => new Map(previous).set(item.id, { itemId: item.id, reviewToken: item.reviewToken, decision }));
  }

  function button(label: string, onPress: () => void, options: { disabled?: boolean; selected?: boolean; primary?: boolean; context?: string; offlineOk?: boolean } = {}) {
    // Sem servidor, tudo que fala com a API fica desligado; navegação e "Verificar conexão" continuam.
    const offlineBlocked = needsNetwork && !options.offlineOk;
    const disabled = Boolean(busy || options.disabled || offlineBlocked);
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={options.context ? `${label}: ${options.context}` : label}
        accessibilityState={{ disabled, selected: options.selected }} onPress={onPress} disabled={disabled}
        style={[s.button, { borderColor: options.selected ? colors.primary : colors.borderStrong,
          backgroundColor: options.primary ? colors.primary : options.selected ? colors.primarySoft : colors.surface,
          opacity: disabled ? 0.55 : 1 }]}>
        <Text style={[s.strong, { color: options.primary ? (scheme === 'dark' ? colors.canvas : colors.surface) : colors.text }]}>{label}</Text>
      </Pressable>
    );
  }

  function field(label: string, props: ComponentProps<typeof TextInput>) {
    return <View style={s.field}>
      <Text style={[s.strong, { color: colors.text }]}>{label}</Text>
      <TextInput {...props} editable={!busy && !needsCheck} accessibilityLabel={label} autoCorrect={false}
        placeholderTextColor={colors.textMuted}
        style={[s.input, { color: colors.text, borderColor: colors.borderStrong, backgroundColor: colors.surface }]} />
    </View>;
  }

  function dateField(label: string, value: string, onChangeText: (value: string) => void, editable: boolean) {
    return <DateField label={label} value={value} onChangeText={onChangeText} colors={colors} editable={editable} />;
  }

  if (isRestoring) return <Screen><ActivityIndicator color={colors.primary} /></Screen>;
  if (!accessToken) return <Redirect href="/login" />;

  const card = [s.card, { backgroundColor: colors.surface, borderColor: colors.border }];
  const text = [s.text, { color: colors.text }];
  const title = [s.strong, { color: colors.text }];
  const items = draft?.items ?? [];
  const choices = reviewChoices(items, decisions);
  const unresolved = choices.filter(choice => choice === null).length;
  const completeChoices = choices.filter((choice): choice is ImportChoice => choice !== null);
  const pageCount = Math.ceil(items.length / pageSize);

  return (
    <Screen avoidKeyboard>
      {button('‹ Voltar', leave, { offlineOk: true })}
      <Text accessibilityRole="header" style={[s.heading, { color: colors.text }]}>Importar PDF</Text>
      {!!busy && <View accessible accessibilityLiveRegion="polite" style={s.row}>
        <ActivityIndicator color={colors.primary} /><Text style={text}>{busy}</Text>
      </View>}
      {!!error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={text}>{error}</Text>}
      {!error && !!shared.notice && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={text}>{shared.notice.message}</Text>}
      {offline.offline && <OfflineNotice message="importar PDF" />}
      {localOnly && <Text accessibilityRole="alert" style={text}>{READ_ONLY_IMPORT_PDF_TEXT}</Text>}

      {draft?.receipt ? (
        <View style={card}>
          <Text accessibilityRole="header" style={title}>Importação concluída</Text>
          <Text style={text}>Salvos: {draft.receipt.saved.length} · Ignorados: {draft.receipt.skippedCount}</Text>
          {button('Voltar para Finanças', leave, { primary: true, offlineOk: true })}
        </View>
      ) : draft ? (
        <>
          <View style={card}>
            <Text accessibilityRole="header" style={title}>Revisar lançamentos</Text>
            <Text accessibilityLiveRegion="polite" style={text}>{items.length} lançamentos · {unresolved} conflitos sem decisão</Text>
            {draft.unparsedRows > 0 && <Text style={text}>Linhas não reconhecidas: {draft.unparsedRows}. Confira com o PDF antes de confirmar.</Text>}
            {needsCheck && button('Consultar importação', checkDraft, { primary: true })}
          </View>
          {edit ? (
            <View style={card}>
              <Text accessibilityRole="header" style={title}>Editar lançamento</Text>
              {field('Descrição', { value: edit.description, onChangeText: description => setEdit({ ...edit, description }) })}
              {dateField('Data', edit.date, date => setEdit({ ...edit, date }), !busy && !needsCheck)}
              {field('Valor em reais', { value: edit.amount, keyboardType: 'decimal-pad', onChangeText: amount => setEdit({ ...edit, amount }) })}
              {button('Recalcular conflitos', saveEdit, { primary: true, disabled: needsCheck })}
              {button('Cancelar edição', () => { setEdit(null); setError(''); }, { offlineOk: true })}
            </View>
          ) : (
            <>
              {items.slice(page * pageSize, (page + 1) * pageSize).map(item => (
                <View key={item.id} style={card}>
                  <Text style={title}>{item.entry.description}</Text>
                  <Text style={text}>{describeEntry(item.entry)}</Text>
                  {item.matchCount > 0 && <>
                    <Text style={title}>Possíveis duplicatas: {item.matchCount}</Text>
                    {item.matches.map(match => <View key={`${match.source}:${match.id}`} style={[s.match, { borderColor: colors.borderStrong }]}>
                      <Text style={title}>{match.entry.description}</Text>
                      <Text style={text}>{describeEntry(match.entry)}</Text>
                      <Text style={text}>{match.source === 'BATCH' ? 'Neste PDF' : 'No histórico'} · {matchReasons[match.reason]}</Text>
                    </View>)}
                  </>}
                  <View style={s.row}>
                    {button('Importar', () => decide(item, 'IMPORT'), { disabled: needsCheck, selected: reviewChoices([item], decisions)[0]?.decision === 'IMPORT', context: item.entry.description })}
                    {button('Ignorar', () => decide(item, 'SKIP'), { disabled: needsCheck, selected: decisions.get(item.id)?.decision === 'SKIP', context: item.entry.description })}
                    {button('Editar', () => {
                      setError('');
                      setEdit({ item, description: item.entry.description, date: isoDateToBr(item.entry.transactionDate), amount: (item.entry.amountCents / 100).toFixed(2).replace('.', ',') });
                    }, { disabled: needsCheck, context: item.entry.description })}
                  </View>
                </View>
              ))}
              {pageCount > 1 && <View style={s.row}>
                {button('Anterior', () => setPage(page - 1), { disabled: page === 0 })}
                <Text style={text}>Página {page + 1} de {pageCount}</Text>
                {button('Próxima', () => setPage(page + 1), { disabled: page + 1 >= pageCount })}
              </View>}
              {button('Confirmar importação', () => confirm(completeChoices), { primary: true, disabled: needsCheck || unresolved > 0 || !items.length })}
            </>
          )}
        </>
      ) : shared.pending ? (
        <View style={card}>
          <Text accessibilityRole="header" style={title}>PDF recebido</Text>
          <Text style={text}>O arquivo compartilhado já foi carregado no app. Confira se ele é um extrato ou uma fatura e toque em Importar PDF recebido. Você vai revisar os lançamentos e os conflitos antes de confirmar.</Text>
          <View style={s.row}>
            {button('Extrato', () => setKind('STATEMENT'), { selected: kind === 'STATEMENT' })}
            {button('Fatura', () => setKind('CARD_BILL'), { selected: kind === 'CARD_BILL' })}
          </View>
          {dateField('Fim do período (se o PDF não informa o ano)', periodEnd, setPeriodEnd, !busy && !needsCheck)}
          {button('Importar PDF recebido', sendShared, { primary: true })}
          {button('Descartar PDF recebido', discardShared, { offlineOk: true })}
        </View>
      ) : shared.receiving ? (
        <View style={card}>
          <View accessible accessibilityLiveRegion="polite" style={s.row}>
            <ActivityIndicator color={colors.primary} /><Text style={text}>Lendo o PDF recebido…</Text>
          </View>
        </View>
      ) : (
        <View style={card}>
          <Text style={text}>Use um PDF com texto selecionável e valores em reais. Limite de 5 MiB e 20 páginas.</Text>
          <View style={s.row}>
            {button('Extrato', () => setKind('STATEMENT'), { selected: kind === 'STATEMENT' })}
            {button('Fatura', () => setKind('CARD_BILL'), { selected: kind === 'CARD_BILL' })}
          </View>
          {dateField('Fim do período (se o PDF não informa o ano)', periodEnd, setPeriodEnd, !busy && !needsCheck)}
          {button('Selecionar PDF', pick, { primary: true })}
        </View>
      )}
      <View style={{ height: insets.bottom }} />
      <ConfirmDialog
        visible={pendingChoices !== null}
        title="Confirmar importação?"
        message={pendingChoices ? `${pendingChoices.filter(choice => choice.decision === 'IMPORT').length} para importar, ${pendingChoices.length - pendingChoices.filter(choice => choice.decision === 'IMPORT').length} para ignorar.` : ''}
        confirmLabel="Confirmar"
        cancelLabel="Voltar à revisão"
        onConfirm={acceptConfirm}
        onCancel={cancelConfirm}
      />
    </Screen>
  );
}

const s = StyleSheet.create({
  heading: { fontSize: 27, fontFamily: 'Inter_800ExtraBold' },
  strong: { fontSize: 15, fontFamily: 'Inter_700Bold' },
  text: { fontSize: 14, lineHeight: 21, fontFamily: 'Inter_400Regular' },
  card: { gap: 12, padding: 16, borderWidth: 1, borderRadius: radius.card },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  field: { gap: 6 },
  match: { borderLeftWidth: 2, paddingLeft: 12, gap: 4 },
  button: { minHeight: 48, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderRadius: radius.control },
  input: { minHeight: 48, paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderRadius: radius.control, fontSize: 15 },
});
