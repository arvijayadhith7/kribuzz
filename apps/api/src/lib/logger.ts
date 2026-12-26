import pino from 'pino';
import { env } from '../config/env.js';

// Redact anything that could carry credentials. Never log passwords, tokens or API keys.
export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
  redact: {
    paths: [
      'password', '*.password', 'token', '*.token', 'req.headers.authorization',
      'authorization', 'apiKey', '*.apiKey', 'GROQ_API_KEY', 'JWT_SECRET', 'password_hash', '*.password_hash',
    ],
    censor: '[redacted]',
  },
});
