import { afterEach, describe, expect, it, vi } from 'vitest';

const files = vi.hoisted(() => new Map<string, string>());
const directories = vi.hoisted(() => new Set<string>());

vi.mock('expo-file-system', () => {
  class Directory {
    path: string;
    constructor(...parts: Array<string | { path: string }>) {
      this.path = parts.map(part => (typeof part === 'string' ? part : part.path)).join('/');
    }
    get exists() { return directories.has(this.path); }
    create() { directories.add(this.path); }
  }
  class File {
    path: string;
    constructor(...parts: Array<string | { path: string }>) {
      this.path = parts.map(part => (typeof part === 'string' ? part : part.path)).join('/');
    }
    get exists() { return files.has(this.path); }
    create() { files.set(this.path, ''); }
    async text() {
      const value = files.get(this.path);
      if (value === undefined) throw new Error('arquivo inexistente');
      return value;
    }
    async write(content: string) { files.set(this.path, content); }
  }
  return { Directory, File, Paths: { document: '/documentos' } };
});

import { createFileOfflineStorage } from './storage';

afterEach(() => {
  files.clear();
  directories.clear();
});

describe('file offline storage', () => {
  it('keeps one queue file per account and never mixes them', async () => {
    const storage = createFileOfflineStorage();
    const queueA = {
      version: 1 as const,
      items: [{
        op: 'create' as const, id: 'local:a', resource: 'expense' as const,
        payload: { description: 'Cafe ficticio', amount: 12.5, transactionDate: '2026-12-24' },
        idempotencyKey: '11111111-1111-4111-8111-111111111111', status: 'pending' as const, attempts: 0, createdAt: '2026-12-24T10:00:00Z',
      }],
    };
    await storage.save('user-a', queueA);

    expect(await storage.load('user-a')).toEqual(queueA);
    expect(await storage.load('user-b')).toEqual({ version: 1, items: [] });
    const names = [...files.keys()].filter(path => path.startsWith('/documentos/offline-queue/queue-'));
    expect(names).toHaveLength(1);
    expect(names[0]).toContain('queue-user-a.json');
  });

  it('sanitizes account ids used in file names', async () => {
    const storage = createFileOfflineStorage();
    await storage.save('a/b:c', { version: 1, items: [] });
    expect([...files.keys()]).toEqual(['/documentos/offline-queue/queue-a_b_c.json']);
  });

  it('returns an empty queue for a missing or corrupted file instead of throwing', async () => {
    const storage = createFileOfflineStorage();
    expect(await storage.load('user-a')).toEqual({ version: 1, items: [] });
    files.set('/documentos/offline-queue/queue-user-a.json', 'isto não é json');
    expect(await storage.load('user-a')).toEqual({ version: 1, items: [] });
  });

  it('normalizes an item left as sending by a crash back to pending when loading', async () => {
    const storage = createFileOfflineStorage();
    files.set('/documentos/offline-queue/queue-user-a.json', JSON.stringify({
      version: 1,
      items: [{
        op: 'create', id: 'local:a', resource: 'income', payload: { description: 'Entrada', amount: 10, transactionDate: '2026-12-24' },
        idempotencyKey: '22222222-2222-4222-8222-222222222222', status: 'sending', attempts: 1, createdAt: '2026-12-24T10:00:00Z',
      }],
    }));
    const loaded = await storage.load('user-a');
    expect(loaded.items[0]!.status).toBe('pending');
  });
});
