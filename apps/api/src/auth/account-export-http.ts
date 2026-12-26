import type { ServerResponse } from 'node:http';
import type { makeAccountExportResponses } from './account-export-responses.js';

type ExportReply = Awaited<ReturnType<ReturnType<typeof makeAccountExportResponses>['download']>>;
type Transport = Pick<ServerResponse, 'statusCode' | 'setHeader' | 'end'>;

// No route registration: translate the trusted export policy result to HTTP.
// end() preserves exact bytes and avoids Express's automatic ETag handling.
export function writeAccountExportReply(res: Transport, reply: ExportReply): void {
  const serialized = reply.body instanceof Uint8Array ? Buffer.from(reply.body) : JSON.stringify(reply.body);
  res.statusCode = reply.status;
  for (const [name, value] of Object.entries(reply.headers)) res.setHeader(name, value);
  res.setHeader('Cache-Control', 'no-store');
  if (typeof serialized === 'string') res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (serialized === undefined) res.end();
  else res.end(serialized);
}
