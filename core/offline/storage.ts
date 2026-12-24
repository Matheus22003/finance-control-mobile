import { Directory, File, Paths } from 'expo-file-system';

import { parseQueue } from './queue';
import type { OfflineStorage } from './controller';
import { emptyQueue, type OfflineQueue } from './types';

const QUEUE_DIRECTORY = 'offline-queue';

function safeName(userId: string): string {
  return userId.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function queueFile(userId: string): File {
  return new File(Paths.document, QUEUE_DIRECTORY, `queue-${safeName(userId)}.json`);
}

/**
 * Fila persistida em arquivo próprio do app (diretório de documentos), um arquivo por conta.
 * O conteúdo é só a fila de operações pendentes: descrição, valor, data e categoria do lançamento.
 */
export function createFileOfflineStorage(): OfflineStorage {
  return {
    async load(userId: string): Promise<OfflineQueue> {
      try {
        const file = queueFile(userId);
        if (!file.exists) return emptyQueue();
        return parseQueue(await file.text());
      } catch {
        return emptyQueue();
      }
    },
    async save(userId: string, queue: OfflineQueue): Promise<void> {
      const directory = new Directory(Paths.document, QUEUE_DIRECTORY);
      if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
      const file = queueFile(userId);
      if (!file.exists) file.create({ intermediates: true, overwrite: true });
      await file.write(JSON.stringify(queue));
    },
  };
}
