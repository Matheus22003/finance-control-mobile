import { describe, expect, it } from 'vitest';

import {
  brDateToIso,
  isoDateToBr,
  maskDateInput,
  todayBr,
} from '@/core/finance/date-input';

describe('maskDateInput', () => {
  it('builds the dd/mm/aaaa mask progressively', () => {
    expect(maskDateInput('')).toBe('');
    expect(maskDateInput('0')).toBe('0');
    expect(maskDateInput('05')).toBe('05');
    expect(maskDateInput('051')).toBe('05/1');
    expect(maskDateInput('0512')).toBe('05/12');
    expect(maskDateInput('05122')).toBe('05/12/2');
    expect(maskDateInput('0512202')).toBe('05/12/202');
    expect(maskDateInput('05122026')).toBe('05/12/2026');
  });

  it('ignores separators and extra digits, so retyping never doubles a slash', () => {
    expect(maskDateInput('05/12/2026')).toBe('05/12/2026');
    expect(maskDateInput('05/12/2026/99')).toBe('05/12/2026');
    expect(maskDateInput('05.12.2026')).toBe('05/12/2026');
    expect(maskDateInput('abc')).toBe('');
  });

  it('keeps backwards deletion usable', () => {
    expect(maskDateInput('05/1')).toBe('05/1');
    expect(maskDateInput('05/')).toBe('05');
  });
});

describe('brDateToIso', () => {
  it('converts a complete date to the API shape', () => {
    expect(brDateToIso('05/12/2026')).toBe('2026-12-05');
    expect(brDateToIso('01/01/2000')).toBe('2000-01-01');
  });

  it('rejects incomplete or impossible dates', () => {
    expect(brDateToIso('')).toBeNull();
    expect(brDateToIso('05/12')).toBeNull();
    expect(brDateToIso('05/12/26')).toBeNull();
    expect(brDateToIso('31/02/2026')).toBeNull();
    expect(brDateToIso('00/12/2026')).toBeNull();
    expect(brDateToIso('05/13/2026')).toBeNull();
    expect(brDateToIso('31/04/2026')).toBeNull();
  });

  it('accepts leap days only in leap years', () => {
    expect(brDateToIso('29/02/2028')).toBe('2028-02-29');
    expect(brDateToIso('29/02/2027')).toBeNull();
  });
});

describe('isoDateToBr', () => {
  it('formats API dates for display', () => {
    expect(isoDateToBr('2026-12-08')).toBe('08/12/2026');
    expect(isoDateToBr('2026-12-08T12:00:00Z')).toBe('08/12/2026');
  });

  it('returns empty for missing values instead of inventing a date', () => {
    expect(isoDateToBr(null)).toBe('');
    expect(isoDateToBr(undefined)).toBe('');
    expect(isoDateToBr('')).toBe('');
  });
});

describe('todayBr', () => {
  it('uses the device calendar, not UTC', () => {
    expect(todayBr(new Date(2026, 11, 8, 1, 30))).toBe('08/12/2026');
    expect(todayBr(new Date(2026, 11, 31, 23, 45))).toBe('31/12/2026');
  });
});
