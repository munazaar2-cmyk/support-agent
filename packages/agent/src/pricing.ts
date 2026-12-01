import { z } from 'zod';

export const ModelPricingSchema = z.object({
  inputUsdPerMillionTokens: z.number().nonnegative(),
  outputUsdPerMillionTokens: z.number().nonnegative(),
  verification: z.literal('unverified estimate'),
}).strict();

export const MODEL_PRICING = {
  'gemini-3.5-flash-lite': {
    inputUsdPerMillionTokens: 0.1,
    outputUsdPerMillionTokens: 0.4,
    verification: 'unverified estimate',
  },
  'fake-model': {
    inputUsdPerMillionTokens: 0,
    outputUsdPerMillionTokens: 0,
    verification: 'unverified estimate',
  },
} as const satisfies Record<string, z.input<typeof ModelPricingSchema>>;

export function calculateCostMicroDollars(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const pricing = Object.entries(MODEL_PRICING)
    .find(([configuredModel]) => configuredModel === model)?.[1];
  if (!pricing) {
    throw new Error(`No token pricing is configured for model "${model}".`);
  }
  const validatedPricing = ModelPricingSchema.parse(pricing);
  const dollars = (
    inputTokens * validatedPricing.inputUsdPerMillionTokens +
    outputTokens * validatedPricing.outputUsdPerMillionTokens
  ) / 1_000_000;
  return Math.round(dollars * 1_000_000);
}

export function calculateCostCents(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  return Math.round(calculateCostMicroDollars(model, inputTokens, outputTokens) / 10_000);
}
