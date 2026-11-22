import type { Request } from 'express';

/**
 * TS-13, ASVS V7.1 · who the request is from. The API listens only on 127.0.0.1 and is reached through nginx (and, in development,
 * through the Next.js server) on the same machine, so only a proxy on the loopback interface is trusted. Express then takes the
 * address that the trusted proxy added last to `X-Forwarded-For`: an address the client wrote into the header itself stays to the
 * left of it and is ignored. Without this setting every participant would be 127.0.0.1, and every limit «per address» would be
 * one limit for the whole site.
 */
export const TRUST_PROXY = 'loopback';

/** The address of the client as Express sees it with `TRUST_PROXY`; never the raw `X-Forwarded-For` (the client writes its start). */
export const clientIp = (req: Pick<Request, 'ip'>): string => req.ip ?? '';
