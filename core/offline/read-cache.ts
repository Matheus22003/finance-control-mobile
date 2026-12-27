import { Directory, File, Paths } from 'expo-file-system';

/** Um corpo de resposta GET guardado para leitura sem rede, com a hora em que foi recebido do servidor. */
export type CachedRead = { savedAt: string; body: unknown };

/**
 * Retrato dos últimos dados recebidos do servidor para UMA conta, guardado só quando a opção
 * «abrir sem internet» está ligada (item 14). `savedAt` é a hora da última leitura bem-sucedida —
 * é o que o selo «Desatualizado desde …» mostra.
 */
export type ReadCacheSnapshot = {
  version: 1;
  userId: string;
  savedAt: string | null;
  entries: Record<string, CachedRead>;
};

export type ReadCache = {
  load(userId: string): Promise<ReadCacheSnapshot | null>;
  save(userId: string, snapshot: ReadCacheSnapshot): Promise<void>;
  remove(userId: string): Promise<void>;
};

const READ_DIRECTORY = 'offline-read';

function safeName(userId: string): string {
  return userId.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function emptyReadSnapshot(userId: string): ReadCacheSnapshot {
  return { version: 1, userId, savedAt: null, entries: {} };
}

/**
 * Lê o retrato do disco recusando qualquer coisa que não seja desta conta: um ficheiro copiado ou
 * renomeado de outra conta (`userId` diferente do pedido) é tratado como inexistente.
 */
export function parseReadSnapshot(raw: string | null | undefined, userId: string): ReadCacheSnapshot | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<ReadCacheSnapshot> | null;
    if (!value || value.version !== 1) return null;
    if (typeof value.userId !== 'string' || value.userId !== userId) return null;
    if (value.savedAt !== null && typeof value.savedAt !== 'string') return null;
    if (!value.entries || typeof value.entries !== 'object' || Array.isArray(value.entries)) return null;
    const entries: Record<string, CachedRead> = {};
    for (const [path, entry] of Object.entries(value.entries as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue;
      const candidate = entry as Partial<CachedRead>;
      if (typeof candidate.savedAt !== 'string' || !('body' in candidate)) continue;
      entries[path] = { savedAt: candidate.savedAt, body: candidate.body };
    }
    return { version: 1, userId, savedAt: typeof value.savedAt === 'string' ? value.savedAt : null, entries };
  } catch {
    return null;
  }
}

export function createMemoryReadCache(): ReadCache & { data: Record<string, ReadCacheSnapshot | undefined> } {
  const data: Record<string, ReadCacheSnapshot | undefined> = {};
  return {
    data,
    async load(userId) {
      const stored = data[userId];
      if (!stored || stored.userId !== userId) return null;
      return JSON.parse(JSON.stringify(stored)) as ReadCacheSnapshot;
    },
    async save(userId, snapshot) {
      data[userId] = JSON.parse(JSON.stringify(snapshot)) as ReadCacheSnapshot;
    },
    async remove(userId) {
      delete data[userId];
    },
  };
}

/** Um arquivo por conta no diretório de documentos do app; nunca mistura contas. */
export function createFileReadCache(): ReadCache {
  function cacheFile(userId: string): File {
    return new File(Paths.document, READ_DIRECTORY, `cache-${safeName(userId)}.json`);
  }
  return {
    async load(userId) {
      try {
        const file = cacheFile(userId);
        if (!file.exists) return null;
        return parseReadSnapshot(await file.text(), userId);
      } catch {
        return null;
      }
    },
    async save(userId, snapshot) {
      const directory = new Directory(Paths.document, READ_DIRECTORY);
      if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
      const file = cacheFile(userId);
      if (!file.exists) file.create({ intermediates: true, overwrite: true });
      await file.write(JSON.stringify(snapshot));
    },
    async remove(userId) {
      try {
        const file = cacheFile(userId);
        if (file.exists) file.delete();
      } catch {
        // Já não existe: o objetivo de apagar está cumprido.
      }
    },
  };
}

/** Cache em arquivo do app; sem o módulo de arquivos, cai para memória (enquanto o app estiver aberto). */
export function createReadCache(): ReadCache {
  try {
    return createFileReadCache();
  } catch {
    return createMemoryReadCache();
  }
}
