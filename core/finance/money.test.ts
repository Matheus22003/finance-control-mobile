import { describe, expect, it } from 'vitest';

import { money } from '@/core/finance/money';

const plain = (value: string) => value.replace(/\u00a0/g, ' ');

describe('money', () => {
  it('formats a positive amount in Brazilian reais as before', () => {
    expect(plain(money(45.67))).toBe('R$ 45,67');
    expect(plain(money(1234.5))).toBe('R$ 1.234,50');
    expect(plain(money('10'))).toBe('R$ 10,00');
  });

  it('writes a negative amount with the typographic minus and a space, never with the hyphen glued to R$ (UX-008)', () => {
    // A lista do mês escreve «− R$ 45,67» (menos tipográfico + espaço); o Intl devolveria
    // «-R$ 45,67». Uma só grafia em todo o app: esta.
    expect(plain(money(-45.67))).toBe('− R$ 45,67');
    expect(plain(money('-45.67'))).toBe('− R$ 45,67');
    expect(plain(money(-1234.5))).toBe('− R$ 1.234,50');
    expect(money(-45.67).startsWith('\u2212 ')).toBe(true);
    expect(money(-45.67)).not.toContain('-');
  });

  it('never shows a negative sign on zero, including negative zero', () => {
    expect(plain(money(0))).toBe('R$ 0,00');
    expect(plain(money(-0))).toBe('R$ 0,00');
    expect(plain(money('-0'))).toBe('R$ 0,00');
  });
});
