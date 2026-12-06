import { describe, expect, it } from 'vitest';

import { formatReportOutcome } from '@/core/finance/report-summary';

describe('formatReportOutcome', () => {
  it('describes a negative balance as a deficit amount', () => {
    const summary = formatReportOutcome(-15, -1500, 6);

    expect(summary).toMatch(/^Déficit de R\$\s15,00 no período$/);
    expect(summary).not.toContain('-1500%');
  });

  it('keeps the savings percentage for non-negative balances', () => {
    expect(formatReportOutcome(75, 25.4, 6)).toBe('Economia de 25% em 6 meses');
  });
});
