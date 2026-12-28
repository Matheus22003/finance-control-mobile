// Guarda o PDF recebido pelo compartilhamento do Android na cache do app.
//
// Regras (critérios QA P6):
// - A cópia para a cache acontece NA CHEGADA, antes de qualquer tela de login ou rede: se o URI
//   original do outro app expirar (ou o app for fechado), a cópia continua legível.
// - O limite de tamanho é aplicado na chegada: PDF acima do limite recebe aviso honesto e NÃO é
//   copiado para a cache.
// - O arquivo copiado não fica para sempre: sai da cache ao concluir a importação (complete), ao
//   descartar (discard), quando outro arquivo chega (substituição) ou depois de SHARED_PDF_MAX_AGE_MS.
// - O retrato (id, tamanho, hora) fica em pending.json ao lado da cópia, para sobreviver ao
//   fechamento do app entre o compartilhamento e o login.
import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';

import { PDF_MAX_BYTES } from '@/core/api/pdf-import-api';
import {
  SHARED_PDF_SAVE_FAILED_MESSAGE, SHARED_PDF_SOURCE_UNREADABLE_MESSAGE, SHARED_PDF_TOO_LARGE_MESSAGE,
  SHARED_PDF_UNREADABLE_MESSAGE,
} from '@/core/api/pdf-import-messages';

import type { PendingSharedPdf, SharedPdfIntakeResult, SharedPdfNotice, SharedPdfPayload } from './types';

export const SHARED_PDF_DIRECTORY = 'shared-pdf';
export const SHARED_PDF_META_FILE = 'pending.json';
export const SHARED_PDF_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const META_VERSION = 1;
const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
// Assinatura de um PDF: "%PDF-" nos primeiros bytes do arquivo.
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];
const PDF_MAGIC_WINDOW = 1024;

export function looksLikePdf(bytes: Uint8Array): boolean {
  if (!bytes || bytes.byteLength < PDF_MAGIC.length) return false;
  const limit = Math.min(bytes.byteLength - PDF_MAGIC.length, PDF_MAGIC_WINDOW - PDF_MAGIC.length);
  for (let start = 0; start <= limit; start += 1) {
    let matched = true;
    for (let offset = 0; offset < PDF_MAGIC.length; offset += 1) {
      if (bytes[start + offset] !== PDF_MAGIC[offset]) { matched = false; break; }
    }
    if (matched) return true;
  }
  return false;
}

type StoredMeta = { version: typeof META_VERSION; pending: { id: string; size: number; receivedAt: string } };

export type SharedPdfStoreOptions = {
  now?: () => number;
  newId?: () => string;
  maxBytes?: number;
  maxAgeMs?: number;
};

export type SharedPdfStore = {
  intake(payloads: SharedPdfPayload[]): Promise<SharedPdfIntakeResult>;
  loadPending(): Promise<PendingSharedPdf | null>;
  readBytes(pending: PendingSharedPdf): Promise<Uint8Array<ArrayBuffer>>;
  complete(pending: PendingSharedPdf): Promise<void>;
  discard(pending: PendingSharedPdf): Promise<void>;
};

function parseMeta(raw: string): StoredMeta['pending'] | null {
  try {
    const parsed = JSON.parse(raw) as Partial<StoredMeta> | null;
    const pending = parsed?.pending;
    if (parsed?.version !== META_VERSION || !pending || typeof pending !== 'object') return null;
    if (typeof pending.id !== 'string' || !ID_PATTERN.test(pending.id)) return null;
    if (typeof pending.size !== 'number' || !Number.isFinite(pending.size) || pending.size <= 0) return null;
    if (typeof pending.receivedAt !== 'string' || Number.isNaN(Date.parse(pending.receivedAt))) return null;
    return { id: pending.id, size: pending.size, receivedAt: pending.receivedAt };
  } catch {
    return null;
  }
}

export function createSharedPdfStore(options: SharedPdfStoreOptions = {}): SharedPdfStore {
  const now = options.now ?? Date.now;
  const newId = options.newId ?? (() => randomUUID());
  const maxBytes = options.maxBytes ?? PDF_MAX_BYTES;
  const maxAgeMs = options.maxAgeMs ?? SHARED_PDF_MAX_AGE_MS;

  const directory = () => new Directory(Paths.cache, SHARED_PDF_DIRECTORY);
  const metaFile = () => new File(Paths.cache, SHARED_PDF_DIRECTORY, SHARED_PDF_META_FILE);
  const copyFile = (id: string) => new File(Paths.cache, SHARED_PDF_DIRECTORY, `${id}.pdf`);

  function removeQuietly(file: File) {
    try { if (file.exists) file.delete(); } catch { /* já não está lá */ }
  }

  // Apaga cópias antigas e, quando keepId é null, também o retrato. Um arquivo novo que falhou no
  // meio do caminho nunca deixa lixo permanente para trás.
  function sweep(keepId: string | null) {
    try {
      const dir = directory();
      if (!dir.exists) return;
      for (const entry of dir.list()) {
        const name = entry.name;
        if (name === SHARED_PDF_META_FILE) {
          if (keepId === null) removeQuietly(metaFile());
        } else if (name.endsWith('.pdf') && name !== `${keepId}.pdf`) {
          removeQuietly(copyFile(name.slice(0, -'.pdf'.length)));
        }
      }
    } catch { /* limpeza é melhor esforço */ }
  }

  async function readMeta(): Promise<StoredMeta['pending'] | null> {
    try {
      const meta = metaFile();
      if (!meta.exists) return null;
      return parseMeta(await meta.text());
    } catch {
      return null;
    }
  }

  async function writeMeta(pending: StoredMeta['pending']) {
    const dir = directory();
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    const meta = metaFile();
    if (!meta.exists) meta.create({ intermediates: true, overwrite: true });
    const payload: StoredMeta = { version: META_VERSION, pending };
    await meta.write(JSON.stringify(payload));
  }

  function rejected(notice: SharedPdfNotice): SharedPdfIntakeResult {
    return { status: 'rejected', notice };
  }

  // Esvazia o espaço: some a cópia pendente e o retrato. Usado quando a chegada nova é recusada.
  async function clearSlot() {
    const meta = await readMeta();
    if (meta) removeQuietly(copyFile(meta.id));
    removeQuietly(metaFile());
    sweep(null);
  }

  async function intake(payloads: SharedPdfPayload[]): Promise<SharedPdfIntakeResult> {
    if (!Array.isArray(payloads) || payloads.length === 0) return { status: 'none' };
    // Um PDF por vez: se o outro app mandar vários, só o primeiro é considerado.
    const payload = payloads[0];
    const reject = async (notice: SharedPdfNotice) => { await clearSlot(); return rejected(notice); };
    const value = typeof payload?.value === 'string' ? payload.value.trim() : '';
    const isFileUri = /^(content|file):\/\//i.test(value);
    if (!isFileUri || payload.shareType === 'text' || payload.shareType === 'url') {
      return reject({ code: 'UNREADABLE', message: SHARED_PDF_UNREADABLE_MESSAGE });
    }

    let source: File;
    let declaredSize: number;
    try {
      source = new File(value);
      declaredSize = source.size;
    } catch {
      return reject({ code: 'SOURCE_UNREADABLE', message: SHARED_PDF_SOURCE_UNREADABLE_MESSAGE });
    }
    // Limite aplicado antes de ler os bytes: arquivo grande demais nem é carregado nem copiado.
    if (declaredSize > maxBytes) {
      return reject({ code: 'TOO_LARGE', message: SHARED_PDF_TOO_LARGE_MESSAGE });
    }

    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await source.bytes();
    } catch {
      return reject({ code: 'SOURCE_UNREADABLE', message: SHARED_PDF_SOURCE_UNREADABLE_MESSAGE });
    }
    if (bytes.byteLength > maxBytes) {
      return reject({ code: 'TOO_LARGE', message: SHARED_PDF_TOO_LARGE_MESSAGE });
    }
    if (!looksLikePdf(bytes)) {
      return reject({ code: 'UNREADABLE', message: SHARED_PDF_UNREADABLE_MESSAGE });
    }

    const id = newId();
    const receivedAt = new Date(now()).toISOString();
    const copy = copyFile(id);
    try {
      const dir = directory();
      if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
      if (!copy.exists) copy.create({ intermediates: true, overwrite: true });
      await copy.write(bytes);
      await writeMeta({ id, size: bytes.byteLength, receivedAt });
    } catch {
      removeQuietly(copy);
      return rejected({ code: 'SAVE_FAILED', message: SHARED_PDF_SAVE_FAILED_MESSAGE });
    }
    const pending: PendingSharedPdf = { id, size: bytes.byteLength, receivedAt, uri: copy.uri };
    sweep(id);
    return { status: 'pending', pending };
  }

  async function loadPending(): Promise<PendingSharedPdf | null> {
    const meta = await readMeta();
    if (!meta) {
      // Sem retrato válido não há pendente; cópias órfãs de uma queda no meio da gravação somem.
      removeQuietly(metaFile());
      sweep(null);
      return null;
    }
    const copy = copyFile(meta.id);
    let exists = false;
    try { exists = copy.exists; } catch { exists = false; }
    const expired = now() - Date.parse(meta.receivedAt) > maxAgeMs;
    if (!exists || expired) {
      removeQuietly(copy);
      removeQuietly(metaFile());
      sweep(null);
      return null;
    }
    return { ...meta, uri: copy.uri };
  }

  async function readBytes(pending: PendingSharedPdf): Promise<Uint8Array<ArrayBuffer>> {
    const copy = copyFile(pending.id);
    if (!copy.exists) throw new Error('O PDF recebido não está mais guardado no app.');
    const bytes = await copy.bytes();
    if (!bytes || bytes.byteLength === 0) throw new Error('O PDF recebido está vazio.');
    return bytes;
  }

  async function release(pending: PendingSharedPdf) {
    removeQuietly(copyFile(pending.id));
    const meta = await readMeta();
    if (meta && meta.id === pending.id) removeQuietly(metaFile());
    sweep(meta && meta.id !== pending.id ? meta.id : null);
  }

  return {
    intake,
    loadPending,
    readBytes,
    complete: release,
    discard: release,
  };
}
