import { describe, expect, it } from 'vitest';

import { formatMonth, formatMonthLabel, localDate, localMonth, monthDateRange, shiftMonth } from '@/core/finance/month';

describe('localMonth', () => {
  it('derives the current month from the device calendar, not UTC', () => {
    const lateMarchLocally = new Date(2026, 2, 31, 23, 30);
    expect(localMonth(lateMarchLocally)).toBe('2026-03');
  });
});

describe('localDate', () => {
  it('uses the device calendar date instead of UTC conversion', () => {
    expect(localDate(new Date(2026, 10, 30, 23, 30))).toBe('2026-11-30');
  });
});

describe('shiftMonth', () => {
  it('shifts months across year boundaries in both directions', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2025-12', 1)).toBe('2026-01');
    expect(shiftMonth('2026-10', -6)).toBe('2026-04');
    expect(shiftMonth('2026-10', 6)).toBe('2027-04');
  });

  it('shifts without drifting on month lengths and leap years', () => {
    expect(shiftMonth('2026-03', -1)).toBe('2026-02');
    expect(shiftMonth('2026-03', 1)).toBe('2026-04');
    expect(shiftMonth('2024-02', 1)).toBe('2024-03');
    expect(shiftMonth('2026-12', 2)).toBe('2027-02');
  });

  it('rejects malformed month values', () => {
    expect(() => shiftMonth('2026-9', 1)).toThrow();
    expect(() => shiftMonth('setembro', 1)).toThrow();
  });
});

describe('monthDateRange', () => {
  it.each([
    ['2026-02', '2026-02-01', '2026-02-28'],
    ['2028-02', '2028-02-01', '2028-02-29'],
    ['2026-04', '2026-04-01', '2026-04-30'],
    ['2026-12', '2026-12-01', '2026-12-31'],
  ])('returns the real calendar bounds for %s', (month, from, to) => {
    expect(monthDateRange(month)).toEqual({ from, to });
  });
});

describe('formatMonth', () => {
  it('formats a month label in Brazilian Portuguese', () => {
    expect(formatMonth('2026-09')).toBe('setembro de 2026');
    expect(formatMonth('2026-01')).toBe('janeiro de 2026');
  });
});

// UX-009: em Relatórios, «Melhor mês» mostrava o valor cru do servidor («2026-07») ao lado de
// «julho de 2026 — dezembro de 2026». O rótulo legível é o mesmo dos outros meses da tela.
describe('formatMonthLabel', () => {
  it('formats a server month as a readable label', () => {
    expect(formatMonthLabel('2026-07')).toBe('julho de 2026');
    expect(formatMonthLabel('2026-12')).toBe('dezembro de 2026');
  });

  it('falls back to the dash when the month is missing or not a YYYY-MM value', () => {
    expect(formatMonthLabel(null)).toBe('—');
    expect(formatMonthLabel(undefined)).toBe('—');
    expect(formatMonthLabel('')).toBe('—');
    expect(formatMonthLabel('2026-13')).toBe('—');
    expect(formatMonthLabel('julho')).toBe('—');
  });
});
