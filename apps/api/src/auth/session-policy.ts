import { createHash } from 'node:crypto';

export const SESSION_MAX_MS = 30 * 24 * 60 * 60 * 1000;
export const sessionTokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
