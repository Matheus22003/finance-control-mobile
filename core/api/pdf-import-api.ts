import { ApiError, request } from './request';

const importsPath = '/api/v1/finance/imports';
export const PDF_MAX_BYTES = 5 * 1024 * 1024;

export type PdfKind = 'STATEMENT' | 'CARD_BILL';
export type ImportDecision = 'IMPORT' | 'SKIP';

export type ImportEntry = {
  kind: 'INCOME' | 'EXPENSE';
  transactionDate: string;
  description: string;
  amountCents: number;
  category: string | null;
};

export type ImportItem = {
  id: string;
  entry: ImportEntry;
  reviewToken: string;
  matchCount: number;
  matches: {
    id: string;
    source: 'EXISTING' | 'BATCH';
    entry: ImportEntry;
    reason: 'SAME_DATE_AMOUNT_DESCRIPTION' | 'SAME_DATE_AND_AMOUNT' | 'NEAR_DATE_AMOUNT_DESCRIPTION';
  }[];
};

export type ImportChoice = {
  itemId: string;
  reviewToken: string;
  decision: ImportDecision;
};

export type PdfImport = {
  id: string;
  documentKind: PdfKind;
  status: 'REVIEW' | 'CONFIRMED';
  expiresAt: string;
  unparsedRows: number;
  items: ImportItem[];
  receipt: {
    confirmedAt: string;
    saved: { itemId: string; transactionId: string; kind: ImportEntry['kind'] }[];
    skippedCount: number;
  } | null;
};

const importPath = (id: string) => `${importsPath}/${encodeURIComponent(id)}`;

export function uploadPdf(token: string, pdf: ArrayBuffer, kind: PdfKind, periodEnd: string) {
  if (pdf.byteLength > PDF_MAX_BYTES) throw new ApiError('PDF acima do limite.', 413);
  const query = new URLSearchParams({ kind });
  if (periodEnd) query.set('periodEnd', periodEnd);
  return request<PdfImport>(`${importsPath}?${query}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/pdf' },
    body: pdf,
  }, token);
}

export function getPdfImport(token: string, id: string) {
  return request<PdfImport>(importPath(id), {}, token);
}

export function editImportItem(token: string, id: string, item: ImportItem, entry: ImportEntry) {
  return request<PdfImport>(`${importPath(id)}/items/${encodeURIComponent(item.id)}`, {
    method: 'PUT',
    body: JSON.stringify({ reviewToken: item.reviewToken, entry }),
  }, token);
}

export function confirmPdfImport(token: string, id: string, choices: ImportChoice[]) {
  return request<NonNullable<PdfImport['receipt']>>(`${importPath(id)}/confirm`, {
    method: 'POST',
    body: JSON.stringify({ choices }),
  }, token);
}

export function reviewChoices(items: ImportItem[], selected: ReadonlyMap<string, ImportChoice>) {
  return items.map(item => {
    const choice = selected.get(item.id);
    if (choice?.reviewToken === item.reviewToken) return choice;
    if (item.matchCount > 0) return null;
    return { itemId: item.id, reviewToken: item.reviewToken, decision: 'IMPORT' } as const;
  });
}
