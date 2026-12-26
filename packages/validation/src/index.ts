import { z } from 'zod';
import { BUCKETS } from '@krikbuzz/shared';

const email = z.string().trim().toLowerCase().email().max(254);

// .strip() (zod default) silently drops unknown keys such as "role": signups can never choose a role.
export const signupSchema = z.object({
  email,
  password: z.string().min(8, 'password must be at least 8 characters').max(128),
  name: z.string().trim().min(1).max(60),
});

export const loginSchema = z.object({
  email,
  password: z.string().min(1).max(128),
});

export const predictionSchema = z.object({
  innings: z.coerce.number().int().min(1).max(2),
  over: z.coerce.number().int().min(1).max(100),
  bucket: z.enum(BUCKETS),
});

export const chatSchema = z.object({
  text: z.string().trim().min(1, 'message is empty').max(280),
});

export const askSchema = z.object({
  question: z.string().trim().min(1).max(300),
});

export const sinceQuerySchema = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});

export const simulateSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('ball') }),
  z.object({ action: z.literal('over') }),
  z.object({ action: z.literal('pause') }),
  z.object({ action: z.literal('resume') }),
  z.object({ action: z.literal('speed'), intervalMs: z.coerce.number().int().min(200).max(60000) }),
  z.object({ action: z.literal('reset') }),
]);

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type PredictionInput = z.infer<typeof predictionSchema>;
export type SimulateInput = z.infer<typeof simulateSchema>;
