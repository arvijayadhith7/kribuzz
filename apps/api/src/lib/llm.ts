import { env } from '../config/env.js';

export interface LlmRequest {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
  json?: boolean;
  timeoutMs?: number;
}
export interface LlmProvider {
  readonly name: string;
  complete(req: LlmRequest): Promise<string>;
}

/** Groq exposes an OpenAI-compatible chat completions API. */
export class GroqProvider implements LlmProvider {
  readonly name = 'groq';
  constructor(private apiKey: string, private model: string, private baseUrl = 'https://api.groq.com/openai/v1') {}

  async complete(req: LlmRequest): Promise<string> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), req.timeoutMs ?? env.LLM_TIMEOUT_MS);
    try {
      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({
          model: this.model,
          temperature: req.temperature ?? 0.2,
          max_tokens: req.maxTokens ?? 160,
          messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }],
          ...(req.json ? { response_format: { type: 'json_object' } } : {}),
        }),
      });
      if (!res.ok) throw new Error(`llm http ${res.status}`);
      const data: any = await res.json();
      const text = data?.choices?.[0]?.message?.content;
      if (typeof text !== 'string' || !text.trim()) throw new Error('llm empty response');
      return text.trim();
    } finally {
      clearTimeout(timer);
    }
  }
}

let provider: LlmProvider | null = env.GROQ_API_KEY ? new GroqProvider(env.GROQ_API_KEY, env.GROQ_MODEL) : null;
export const getLlm = () => provider;
/** Test seam / alternative provider hook. */
export const setLlm = (p: LlmProvider | null) => { provider = p; };

/** Numbers appearing in text (used to verify model output only repeats numbers present in the verified facts). */
export function numbersIn(text: string): string[] {
  return text.match(/\d+(?:\.\d+)?/g) ?? [];
}
export function onlyAllowedNumbers(text: string, allowed: Iterable<string | number>): boolean {
  const ok = new Set([...allowed].map(String));
  return numbersIn(text).every((n) => ok.has(n) || ok.has(String(parseFloat(n))));
}
