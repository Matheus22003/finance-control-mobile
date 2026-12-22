import { afterEach, describe, expect, it, vi } from 'vitest';

import { confirmPdfImport, PDF_MAX_BYTES, reviewChoices, uploadPdf, type ImportItem } from './pdf-import-api';

const item: ImportItem = {
  id: 'item-1',
  entry: { kind: 'EXPENSE', transactionDate: '2026-12-08', description: 'Exemplo', amountCents: 1500, category: 'OTHER' },
  reviewToken: 'token-1',
  matchCount: 0,
  matches: [],
};

afterEach(() => vi.unstubAllGlobals());

describe('PDF imports', () => {
  it('sends raw bytes as PDF through the authenticated BFF', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ id: 'draft' }));
    vi.stubGlobal('fetch', fetchMock);
    const body = new Uint8Array([37, 80, 68, 70]).buffer;

    await uploadPdf('access', body, 'CARD_BILL', '2026-12-31');

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toMatch(/\/api\/v1\/finance\/imports\?kind=CARD_BILL&periodEnd=2026-12-31$/);
    expect(init?.body).toBe(body);
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/pdf');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access');
    expect(() => uploadPdf('access', new ArrayBuffer(PDF_MAX_BYTES + 1), 'STATEMENT', '')).toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('requires explicit decisions for each conflict and forgets choices when its token changes', () => {
    const picked = { itemId: item.id, reviewToken: item.reviewToken, decision: 'SKIP' } as const;
    const conflict = { ...item, matchCount: 1 };
    const unchanged = { ...item, id: 'item-2' };

    expect(reviewChoices([conflict], new Map())).toEqual([null]);
    expect(reviewChoices([conflict], new Map([[item.id, picked]]))).toEqual([picked]);
    expect(reviewChoices([{ ...conflict, reviewToken: 'changed' }, unchanged], new Map([[item.id, picked]]))).toEqual([
      null, { itemId: 'item-2', reviewToken: 'token-1', decision: 'IMPORT' },
    ]);
  });

  it('posts the choices to the same draft and reads the confirmation receipt', async () => {
    const receipt = { confirmedAt: '2026-12-22T13:00:00Z', saved: [], skippedCount: 1 };
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json(receipt));
    vi.stubGlobal('fetch', fetchMock);
    const choices = [{ itemId: item.id, reviewToken: item.reviewToken, decision: 'SKIP' }] as const;

    await expect(confirmPdfImport('access', 'same-draft', [...choices])).resolves.toEqual(receipt);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toMatch(/\/api\/v1\/finance\/imports\/same-draft\/confirm$/);
    expect(JSON.parse(String(init?.body))).toEqual({ choices });
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
  });
});
