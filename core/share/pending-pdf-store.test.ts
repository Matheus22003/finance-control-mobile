import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  addSource, expireSource, fakeFs, pdfBytes, readsOf, resetFakeFileSystem, sharedPdfCacheBytes, sharedPdfCacheFiles,
} from './expo-file-system-double';

vi.mock('expo-file-system', async () => (await import('./expo-file-system-double')).expoFileSystemDouble());

import { PDF_MAX_BYTES } from '@/core/api/pdf-import-api';
import {
  SHARED_PDF_SAVE_FAILED_MESSAGE, SHARED_PDF_SOURCE_UNREADABLE_MESSAGE, SHARED_PDF_TOO_LARGE_MESSAGE,
  SHARED_PDF_UNREADABLE_MESSAGE,
} from '@/core/api/pdf-import-messages';
import {
  createSharedPdfStore, looksLikePdf, SHARED_PDF_DIRECTORY, SHARED_PDF_MAX_AGE_MS, SHARED_PDF_META_FILE,
} from './pending-pdf-store';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SOURCE = 'content://com.android.providers.downloads.documents/document/42';
const MINUTE = 60 * 1000;

function ids(...values: string[]) {
  let index = 0;
  return () => values[Math.min(index++, values.length - 1)];
}

function makeStore(start = Date.parse('2026-12-28T12:00:00.000Z'), extra: { newId?: () => string; maxBytes?: number } = {}) {
  let clock = start;
  const store = createSharedPdfStore({ now: () => clock, newId: extra.newId ?? ids('recebido-1'), ...extra });
  return { store, advance: (ms: number) => { clock += ms; }, now: () => clock };
}

describe('looksLikePdf', () => {
  it('aceita arquivo que começa com %PDF- e recusa outros conteúdos', () => {
    expect(looksLikePdf(pdfBytes(32))).toBe(true);
    expect(looksLikePdf(new TextEncoder().encode('  %PDF-1.4 resto'))).toBe(true);
    expect(looksLikePdf(new TextEncoder().encode('<html>não é pdf</html>'))).toBe(false);
    expect(looksLikePdf(new TextEncoder().encode('%PDF'))).toBe(false);
    expect(looksLikePdf(new Uint8Array(0))).toBe(false);
    // Assinatura tarde demais (depois dos primeiros 1024 bytes) não conta.
    const late = new Uint8Array(1200);
    late.set(new TextEncoder().encode('%PDF-1.7'), 1100);
    expect(looksLikePdf(late)).toBe(false);
  });
});

describe('recebimento do PDF compartilhado (cache do app)', () => {
  beforeEach(() => { resetFakeFileSystem(); });

  it('copia o PDF para a cache do app NA CHEGADA e devolve o pendente apontando para a cópia', async () => {
    const bytes = pdfBytes(120);
    addSource(SOURCE, bytes);
    const { store, now } = makeStore();
    const result = await store.intake([{ value: SOURCE, mimeType: 'application/pdf', shareType: 'file' }]);
    expect(result.status).toBe('pending');
    if (result.status !== 'pending') return;
    expect(result.pending).toEqual({
      id: 'recebido-1', size: 120, receivedAt: new Date(now()).toISOString(),
      uri: 'file:///cache/shared-pdf/recebido-1.pdf',
    });
    // O pendente nunca guarda o URI original do outro app.
    expect(JSON.stringify(result.pending)).not.toContain('content://');
    expect(sharedPdfCacheFiles()).toEqual(['pending.json', 'recebido-1.pdf']);
    expect([...(sharedPdfCacheBytes('recebido-1.pdf') ?? [])]).toEqual([...bytes]);
    // O retrato em disco tem só id, tamanho e hora.
    const meta = JSON.parse(new TextDecoder().decode(sharedPdfCacheBytes(SHARED_PDF_META_FILE)));
    expect(meta).toEqual({ version: 1, pending: { id: 'recebido-1', size: 120, receivedAt: new Date(now()).toISOString() } });
  });

  it('sobrevive à expiração do URI original: depois que o outro app fecha a leitura, a cópia ainda é lida', async () => {
    const bytes = pdfBytes(200);
    addSource(SOURCE, bytes);
    const { store, advance } = makeStore();
    const result = await store.intake([{ value: SOURCE, mimeType: 'application/pdf' }]);
    expect(result.status).toBe('pending');
    expect(readsOf(SOURCE)).toBe(1);

    // O provedor do outro app expira o URI (permissão temporária acabou).
    expireSource(SOURCE);
    advance(10 * MINUTE);
    // O app foi fechado e reaberto: outra instância do armazenamento lê só a cache.
    const reopened = createSharedPdfStore({ now: () => Date.parse('2026-12-28T12:10:00.000Z') });
    const loaded = await reopened.loadPending();
    expect(loaded).not.toBeNull();
    expect(loaded?.id).toBe('recebido-1');
    expect(loaded?.uri).toBe('file:///cache/shared-pdf/recebido-1.pdf');
    const readBack = await reopened.readBytes(loaded!);
    expect([...readBack]).toEqual([...bytes]);
    expect(readsOf(SOURCE)).toBe(1);
  });

  it('aplica o limite de tamanho na chegada: PDF acima de PDF_MAX_BYTES é recusado sem ser lido nem copiado', async () => {
    const big = 'content://outro/app/grande';
    addSource(big, pdfBytes(64), { declaredSize: PDF_MAX_BYTES + 1 });
    const { store } = makeStore();
    const result = await store.intake([{ value: big, mimeType: 'application/pdf' }]);
    expect(result).toEqual({ status: 'rejected', notice: { code: 'TOO_LARGE', message: SHARED_PDF_TOO_LARGE_MESSAGE } });
    // Nem abriu o arquivo, nem encheu a cache.
    expect(readsOf(big)).toBe(0);
    expect(sharedPdfCacheFiles()).toEqual([]);
    expect(fakeFs.dirs.size).toBe(0);
  });

  it('quando o provedor não informa o tamanho, o limite é conferido depois da leitura e nada é copiado', async () => {
    const unknown = 'content://outro/app/sem-tamanho';
    addSource(unknown, pdfBytes(64), { declaredSize: null });
    const { store } = makeStore(Date.parse('2026-12-28T12:00:00.000Z'), { maxBytes: 32 });
    const result = await store.intake([{ value: unknown }]);
    expect(result).toEqual({ status: 'rejected', notice: { code: 'TOO_LARGE', message: SHARED_PDF_TOO_LARGE_MESSAGE } });
    expect(sharedPdfCacheFiles()).toEqual([]);
  });

  it('exatamente no limite é aceito', async () => {
    addSource(SOURCE, pdfBytes(64), { declaredSize: 64 });
    const { store } = makeStore();
    const result = await store.intake([{ value: SOURCE }]);
    expect(result.status).toBe('pending');
  });

  it('PDF inválido ou que não é PDF recebe mensagem honesta de ilegível e não deixa nada na cache', async () => {
    const notPdf = 'content://outro/app/texto';
    addSource(notPdf, new TextEncoder().encode('isto não é um pdf'));
    const { store } = makeStore();
    const result = await store.intake([{ value: notPdf, mimeType: 'application/pdf' }]);
    expect(result).toEqual({ status: 'rejected', notice: { code: 'UNREADABLE', message: SHARED_PDF_UNREADABLE_MESSAGE } });
    expect(sharedPdfCacheFiles()).toEqual([]);

    addSource(SOURCE, new Uint8Array(0));
    expect(await store.intake([{ value: SOURCE }])).toEqual({ status: 'rejected', notice: { code: 'UNREADABLE', message: SHARED_PDF_UNREADABLE_MESSAGE } });
    expect(sharedPdfCacheFiles()).toEqual([]);
  });

  it('payload de texto ou sem URI de arquivo não é tratado como PDF', async () => {
    const { store } = makeStore();
    expect(await store.intake([{ value: 'texto qualquer', shareType: 'text' }]))
      .toEqual({ status: 'rejected', notice: { code: 'UNREADABLE', message: SHARED_PDF_UNREADABLE_MESSAGE } });
    expect(await store.intake([{ value: 'https://exemplo.invalid/pdf', shareType: 'url' }]))
      .toEqual({ status: 'rejected', notice: { code: 'UNREADABLE', message: SHARED_PDF_UNREADABLE_MESSAGE } });
    expect(sharedPdfCacheFiles()).toEqual([]);
  });

  it('URI que o app não consegue abrir (permissão negada, provedor caiu) recebe mensagem própria sem travar', async () => {
    const denied = 'content://outro/app/negado';
    addSource(denied, pdfBytes(80), { failSize: true });
    const { store } = makeStore();
    const result = await store.intake([{ value: denied }]);
    expect(result).toEqual({ status: 'rejected', notice: { code: 'SOURCE_UNREADABLE', message: SHARED_PDF_SOURCE_UNREADABLE_MESSAGE } });
    expect(sharedPdfCacheFiles()).toEqual([]);

    const broken = 'content://outro/app/quebrado';
    addSource(broken, null, { failRead: true });
    expect(await store.intake([{ value: broken }]))
      .toEqual({ status: 'rejected', notice: { code: 'SOURCE_UNREADABLE', message: SHARED_PDF_SOURCE_UNREADABLE_MESSAGE } });
  });

  it('falha ao gravar na cache devolve aviso e não deixa cópia pela metade', async () => {
    addSource(SOURCE, pdfBytes(80));
    fakeFs.failWrite = uri => uri.endsWith(`${SHARED_PDF_DIRECTORY}/recebido-1.pdf`);
    const { store } = makeStore();
    const result = await store.intake([{ value: SOURCE }]);
    expect(result).toEqual({ status: 'rejected', notice: { code: 'SAVE_FAILED', message: SHARED_PDF_SAVE_FAILED_MESSAGE } });
    expect(sharedPdfCacheFiles()).toEqual([]);
    expect(await store.loadPending()).toBeNull();
  });

  it('sem payload não mexe no que já estava guardado', async () => {
    addSource(SOURCE, pdfBytes(90));
    const { store } = makeStore();
    const first = await store.intake([{ value: SOURCE }]);
    expect(first.status).toBe('pending');
    expect(await store.intake([])).toEqual({ status: 'none' });
    expect(sharedPdfCacheFiles()).toEqual(['pending.json', 'recebido-1.pdf']);
  });

  it('um PDF por vez: com vários payloads, só o primeiro é considerado', async () => {
    const first = 'content://outro/app/primeiro';
    const second = 'content://outro/app/segundo';
    addSource(first, pdfBytes(70, '%PDF-1.4 primeiro'));
    addSource(second, pdfBytes(90, '%PDF-1.4 segundo'));
    const { store } = makeStore();
    const result = await store.intake([{ value: first }, { value: second }]);
    expect(result.status).toBe('pending');
    if (result.status !== 'pending') return;
    expect(result.pending.size).toBe(70);
    expect(readsOf(second)).toBe(0);
    expect(sharedPdfCacheFiles()).toEqual(['pending.json', 'recebido-1.pdf']);
  });

  it('um novo compartilhamento substitui o anterior e apaga a cópia antiga', async () => {
    const other = 'content://outro/app/outro';
    addSource(SOURCE, pdfBytes(70));
    addSource(other, pdfBytes(90));
    const { store } = makeStore(Date.parse('2026-12-28T12:00:00.000Z'), { newId: ids('primeiro', 'segundo') });
    const first = await store.intake([{ value: SOURCE }]);
    expect(first.status).toBe('pending');
    const second = await store.intake([{ value: other }]);
    expect(second.status).toBe('pending');
    if (second.status !== 'pending') return;
    expect(second.pending.id).toBe('segundo');
    expect(second.pending.size).toBe(90);
    expect(sharedPdfCacheFiles()).toEqual(['pending.json', 'segundo.pdf']);
    expect((await store.loadPending())?.id).toBe('segundo');
  });

  it('uma chegada recusada (ex.: grande demais) limpa o pendente antigo para não importar o arquivo errado', async () => {
    const big = 'content://outro/app/grande';
    addSource(SOURCE, pdfBytes(70));
    addSource(big, pdfBytes(64), { declaredSize: PDF_MAX_BYTES + 10 });
    const { store } = makeStore();
    expect((await store.intake([{ value: SOURCE }])).status).toBe('pending');
    const rejected = await store.intake([{ value: big }]);
    expect(rejected.status).toBe('rejected');
    expect(sharedPdfCacheFiles()).toEqual([]);
    expect(await store.loadPending()).toBeNull();
  });

  it('concluir a importação apaga a cópia e o retrato: a cache não guarda o extrato no fim do fluxo', async () => {
    addSource(SOURCE, pdfBytes(100));
    const { store } = makeStore();
    const result = await store.intake([{ value: SOURCE }]);
    if (result.status !== 'pending') throw new Error('esperava pendente');
    await store.complete(result.pending);
    expect(sharedPdfCacheFiles()).toEqual([]);
    expect(await store.loadPending()).toBeNull();
    // Concluir de novo (ex.: toque duplo) não quebra.
    await store.complete(result.pending);
    expect(sharedPdfCacheFiles()).toEqual([]);
  });

  it('descartar apaga a cópia; e o pendente antigo não some quando outro já foi guardado no lugar', async () => {
    const other = 'content://outro/app/outro';
    addSource(SOURCE, pdfBytes(70));
    addSource(other, pdfBytes(90));
    const { store } = makeStore(Date.parse('2026-12-28T12:00:00.000Z'), { newId: ids('primeiro', 'segundo', 'terceiro') });
    const first = await store.intake([{ value: SOURCE }]);
    if (first.status !== 'pending') throw new Error('esperava pendente');
    await store.discard(first.pending);
    expect(sharedPdfCacheFiles()).toEqual([]);
    expect(await store.loadPending()).toBeNull();

    const again = await store.intake([{ value: SOURCE }]);
    if (again.status !== 'pending') throw new Error('esperava pendente');
    expect(again.pending.id).toBe('segundo');
    const second = await store.intake([{ value: other }]);
    expect(second.status).toBe('pending');
    if (second.status !== 'pending') throw new Error('esperava pendente');
    expect(second.pending.id).toBe('terceiro');
    // Descarte atrasado do anterior não pode apagar o atual.
    await store.discard(again.pending);
    expect(sharedPdfCacheFiles()).toEqual(['pending.json', 'terceiro.pdf']);
    expect((await store.loadPending())?.id).toBe('terceiro');
  });

  it('o pendente vale por 24 h; depois disso some da cache ao abrir o app', async () => {
    addSource(SOURCE, pdfBytes(70));
    const { store, advance } = makeStore();
    const result = await store.intake([{ value: SOURCE }]);
    expect(result.status).toBe('pending');
    advance(SHARED_PDF_MAX_AGE_MS);
    expect((await store.loadPending())?.id).toBe('recebido-1');
    advance(1);
    expect(await store.loadPending()).toBeNull();
    expect(sharedPdfCacheFiles()).toEqual([]);
  });

  it('retrato corrompido ou cópia ausente não trava: limpa os restos e devolve nada', async () => {
    addSource(SOURCE, pdfBytes(70));
    const { store } = makeStore();
    await store.intake([{ value: SOURCE }]);
    fakeFs.files.set('file:///cache/shared-pdf/pending.json', new TextEncoder().encode('{isto não é json'));
    expect(await store.loadPending()).toBeNull();
    expect(sharedPdfCacheFiles()).toEqual([]);

    addSource(SOURCE, pdfBytes(70));
    await store.intake([{ value: SOURCE }]);
    fakeFs.files.delete('file:///cache/shared-pdf/recebido-1.pdf');
    expect(await store.loadPending()).toBeNull();
    expect(sharedPdfCacheFiles()).toEqual([]);
  });

  it('retrato com id fora do padrão é recusado (não apaga nada fora da pasta shared-pdf)', async () => {
    fakeFs.dirs.add('file:///cache/shared-pdf');
    fakeFs.files.set('file:///cache/outro.pdf', pdfBytes(20));
    fakeFs.files.set('file:///cache/shared-pdf/pending.json', new TextEncoder().encode(JSON.stringify({
      version: 1, pending: { id: '../outro', size: 20, receivedAt: '2026-12-28T12:00:00.000Z' },
    })));
    const { store } = makeStore();
    expect(await store.loadPending()).toBeNull();
    expect(fakeFs.files.has('file:///cache/outro.pdf')).toBe(true);
    expect(sharedPdfCacheFiles()).toEqual([]);
  });

  it('lê os bytes da cópia e reclama quando a cópia sumiu', async () => {
    addSource(SOURCE, pdfBytes(50));
    const { store } = makeStore();
    const result = await store.intake([{ value: SOURCE }]);
    if (result.status !== 'pending') throw new Error('esperava pendente');
    expect((await store.readBytes(result.pending)).byteLength).toBe(50);
    fakeFs.files.delete('file:///cache/shared-pdf/recebido-1.pdf');
    await expect(store.readBytes(result.pending)).rejects.toThrow();
  });
});
