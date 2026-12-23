import { Directory, File, Paths } from 'expo-file-system';

import type { ReportOverview } from '@/core/api/finance-api';

export type CachedReport = { from: string; to: string; savedAt: string; report: ReportOverview };

/** Último relatório carregado no servidor, por conta, para mostrar (marcado como desatualizado) sem conexão. */
export type ReportCache = {
  load(userId: string): Promise<CachedReport | null>;
  save(userId: string, entry: CachedReport): Promise<void>;
};

const REPORT_DIRECTORY = 'offline-reports';

function safeName(userId: string): string {
  return userId.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function parseCached(raw: string): CachedReport | null {
  try {
    const value = JSON.parse(raw) as Partial<CachedReport> | null;
    if (!value || typeof value.from !== 'string' || typeof value.to !== 'string' || typeof value.savedAt !== 'string') return null;
    const report = value.report as Partial<ReportOverview> | undefined;
    if (!report || typeof report !== 'object' || !report.finance || !report.highlights || !report.debts) return null;
    if (typeof report.fromMonth !== 'string' || typeof report.toMonth !== 'string') return null;
    return { from: value.from, to: value.to, savedAt: value.savedAt, report: report as ReportOverview };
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
        return parseCached(await file.text());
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
        await file.write(JSON.stringify(entry));
      } catch {
        // Sem cache em disco o relatório continua valendo em memória enquanto a tela estiver aberta.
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
