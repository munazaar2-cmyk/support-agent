import { describe, expect, it } from 'vitest';
import { calculateCostCents, calculateCostMicroDollars } from './pricing.ts';

describe('token cost accounting', () => {
  it('retains sub-cent usage in integer micro-dollars and derives cents', () => {
    const microDollars = calculateCostMicroDollars(
      'gemini-3.5-flash-lite',
      4900,
      300,
    );

    expect(microDollars).toBe(610);
    expect(calculateCostCents('gemini-3.5-flash-lite', 4900, 300)).toBe(0);
    expect((microDollars / 1_000_000).toFixed(6)).toBe('0.000610');
  });

  it('fails loudly when a model has no pricing entry', () => {
    expect(() => calculateCostMicroDollars('unpriced-model', 0, 0))
      .toThrow('No token pricing is configured for model "unpriced-model".');
  });
});
