import { Directory, File, Paths } from 'expo-file-system';

import type { ReportOverview } from '@/core/api/finance-api';

export type CachedReport = { from: string; to: string; savedAt: string; report: ReportOverview };

/** Último relatório carregado no servidor, por conta, para mostrar (marcado como desatualizado) sem conexão. */
export type ReportCache = {
  load(userId: string): Promise<CachedReport | null>;
  save(userId: string, entry: CachedReport): Promise<void>;
  /** Apaga o relatório guardado desta conta (item 14: desligar a opção e terminar sessão limpam). */
  remove?(userId: string): Promise<void>;
};

const REPORT_DIRECTORY = 'offline-reports';

function safeName(userId: string): string {
  return userId.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function parseCached(value: Partial<CachedReport> | null | undefined): CachedReport | null {
  if (!value || typeof value.from !== 'string' || typeof value.to !== 'string' || typeof value.savedAt !== 'string') return null;
  const report = value.report as Partial<ReportOverview> | undefined;
  if (!report || typeof report !== 'object' || !report.finance || !report.highlights || !report.debts) return null;
  if (typeof report.fromMonth !== 'string' || typeof report.toMonth !== 'string') return null;
  return { from: value.from, to: value.to, savedAt: value.savedAt, report: report as ReportOverview };
}

/**
 * Item 14 (C6): o ficheiro no disco identifica a conta dona. Um ficheiro copiado ou renomeado de
 * outra conta é recusado na leitura — nunca é mostrado a quem não o guardou.
 */
function parseStoredReport(raw: string, userId: string): CachedReport | null {
  try {
    const stored = JSON.parse(raw) as { userId?: unknown; entry?: Partial<CachedReport> } | null;
    if (!stored || typeof stored.userId !== 'string' || stored.userId !== userId) return null;
    return parseCached(stored.entry);
  } catch {
    return null;
  }
}

export function createMemoryReportCache(): ReportCache & { data: Record<string, CachedReport | undefined> } {
  const data: Record<string, CachedReport | undefined> = {};
  return {
    data,
    async load(userId) {
      return data[userId] ?? null;
    },
    async save(userId, entry) {
      data[userId] = entry;
    },
    async remove(userId) {
      delete data[userId];
    },
  };
}

/** Um arquivo por conta no diretório de documentos do app; nunca mistura contas. */
export function createFileReportCache(): ReportCache {
  function reportFile(userId: string): File {
    return new File(Paths.document, REPORT_DIRECTORY, `report-${safeName(userId)}.json`);
  }
  return {
    async load(userId) {
      try {
        const file = reportFile(userId);
        if (!file.exists) return null;
        return parseStoredReport(await file.text(), userId);
      } catch {
        return null;
      }
    },
    async save(userId, entry) {
      try {
        const directory = new Directory(Paths.document, REPORT_DIRECTORY);
        if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
        const file = reportFile(userId);
        if (!file.exists) file.create({ intermediates: true, overwrite: true });
        await file.write(JSON.stringify({ userId, entry }));
      } catch {
        // Sem cache em disco o relatório continua valendo em memória enquanto a tela estiver aberta.
      }
    },
    async remove(userId) {
      try {
        const file = reportFile(userId);
        if (file.exists) file.delete();
      } catch {
        // Já não existe.
      }
    },
  };
}

/** Cache em arquivo do app; sem o módulo de arquivos, cai para memória (enquanto o app estiver aberto). */
export function createReportCache(): ReportCache {
  try {
    return createFileReportCache();
  } catch {
    return createMemoryReportCache();
  }
}
