import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
  directories: new Set<string>(),
}));

vi.mock('expo-file-system', () => {
  class Directory {
    path: string;
    constructor(...parts: Array<string | { path: string }>) {
      this.path = parts.map(part => (typeof part === 'string' ? part : part.path)).join('/');
    }
    get exists() { return disk.directories.has(this.path); }
    create() { disk.directories.add(this.path); }
  }
  class File {
    path: string;
    constructor(...parts: Array<string | { path: string }>) {
      this.path = parts.map(part => (typeof part === 'string' ? part : part.path)).join('/');
    }
    get exists() { return disk.files.has(this.path); }
    create(init?: { overwrite?: boolean }) { if (!disk.files.has(this.path) || init?.overwrite) disk.files.set(this.path, ''); }
    async text() {
      const value = disk.files.get(this.path);
      if (value === undefined) throw new Error('inexistente');
      return value;
    }
    async write(content: string) { disk.files.set(this.path, content); }
    delete() { disk.files.delete(this.path); }
  }
  return { Directory, File, Paths: { document: '/documentos' } };
});

import { createFileReadCache, createMemoryReadCache, createReadCache, emptyReadSnapshot, parseReadSnapshot } from './read-cache';

const snapshot = (userId: string) => ({
  version: 1 as const,
  userId,
  savedAt: '2026-12-27T09:12:00.000Z',
  entries: { '/api/v1/dashboard': { savedAt: '2026-12-27T09:12:00.000Z', body: { balance: 120, totalIncome: 200, totalExpenses: 80 } } },
});

beforeEach(() => {
  disk.files.clear();
  disk.directories.clear();
});

afterEach(() => {
  disk.files.clear();
  disk.directories.clear();
});

describe('item 14 — cache de leitura por conta (C6)', () => {
  it('guarda um ficheiro por conta, com o dono lá dentro, e não mistura contas', async () => {
    const cache = createFileReadCache();
    await cache.save('user-a', snapshot('user-a'));
    expect([...disk.files.keys()]).toEqual(['/documentos/offline-read/cache-user-a.json']);
    const stored = JSON.parse(disk.files.get('/documentos/offline-read/cache-user-a.json')!);
    expect(stored.userId).toBe('user-a');

    expect(await cache.load('user-a')).toEqual(snapshot('user-a'));
    expect(await cache.load('user-b')).toBeNull();
  });

  it('recusa um ficheiro de outra conta copiado para o nome desta conta', async () => {
    const cache = createFileReadCache();
    await cache.save('user-a', snapshot('user-a'));
    // Cópia do ficheiro de A com o nome de B: o conteúdo continua a dizer user-a.
    disk.files.set('/documentos/offline-read/cache-user-b.json', disk.files.get('/documentos/offline-read/cache-user-a.json')!);
    expect(await cache.load('user-b')).toBeNull();
    expect(parseReadSnapshot(disk.files.get('/documentos/offline-read/cache-user-a.json')!, 'user-b')).toBeNull();
  });

  it('ignora ficheiros ausentes, corrompidos ou de versão desconhecida em vez de rebentar', async () => {
    const cache = createFileReadCache();
    expect(await cache.load('user-a')).toBeNull();
    disk.files.set('/documentos/offline-read/cache-user-a.json', 'isto não é json');
    expect(await cache.load('user-a')).toBeNull();
    disk.files.set('/documentos/offline-read/cache-user-a.json', JSON.stringify({ version: 2, userId: 'user-a', savedAt: null, entries: {} }));
    expect(await cache.load('user-a')).toBeNull();
    disk.files.set('/documentos/offline-read/cache-user-a.json', JSON.stringify({ version: 1, userId: 'user-a', savedAt: null, entries: { '/x': { savedAt: '2026-12-27T00:00:00Z' } } }));
    expect(await cache.load('user-a')).toEqual({ version: 1, userId: 'user-a', savedAt: null, entries: {} });
  });

  it('remove apaga só o ficheiro da conta pedida', async () => {
    const cache = createFileReadCache();
    await cache.save('user-a', snapshot('user-a'));
    await cache.save('user-b', snapshot('user-b'));
    await cache.remove('user-a');
    expect(disk.files.has('/documentos/offline-read/cache-user-a.json')).toBe(false);
    expect(disk.files.has('/documentos/offline-read/cache-user-b.json')).toBe(true);
    // Remover outra vez não rebenta.
    await expect(cache.remove('user-a')).resolves.toBeUndefined();
  });

  it('sanea o id da conta no nome do ficheiro', async () => {
    const cache = createFileReadCache();
    await cache.save('a/b:c', snapshot('a/b:c'));
    expect([...disk.files.keys()]).toEqual(['/documentos/offline-read/cache-a_b_c.json']);
  });

  it('a cache em memória faz o mesmo contrato', async () => {
    const cache = createMemoryReadCache();
    expect(await cache.load('user-a')).toBeNull();
    await cache.save('user-a', snapshot('user-a'));
    expect(await cache.load('user-a')).toEqual(snapshot('user-a'));
    await cache.remove('user-a');
    expect(await cache.load('user-a')).toBeNull();
  });

  it('createReadCache usa o ficheiro quando o módulo existe', async () => {
    await createReadCache().save('user-a', snapshot('user-a'));
    expect(disk.files.has('/documentos/offline-read/cache-user-a.json')).toBe(true);
    expect(emptyReadSnapshot('user-a')).toEqual({ version: 1, userId: 'user-a', savedAt: null, entries: {} });
  });
});
