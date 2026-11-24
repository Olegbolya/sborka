/** Address of the API from the browser: the same origin, nginx / Next.js rewrites send `/api/*` to the API. */
const API_BASE = '/api/v1';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** 409 of the draft: the revision the server has now. */
    readonly currentRevision?: number,
    /** Details the API adds to an error (the list of problems of a refused publication). */
    readonly issues?: Array<{ code: string; message: string; path: Array<string | number> }>,
    /** OPTION_TAKEN (B-24): the options someone else took first, to bring the participant back to the question. */
    readonly takenOptionIds?: string[],
    /** CAPTCHA_REQUIRED (TS-13): the public key of the SmartCaptcha widget. */
    readonly captchaKey?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Reads the error the API sends (`{error:{code,message}}` or Nest's `{message}`); the text is already Russian. */
async function toApiError(res: Response): Promise<ApiError> {
  let code = 'UNKNOWN';
  let message = 'Что-то пошло не так. Попробуйте ещё раз.';
  let revision: number | undefined;
  let issues: ApiError['issues'];
  let taken: string[] | undefined;
  let captchaKey: string | undefined;
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string; currentRevision?: number; issues?: ApiError['issues']; takenOptionIds?: unknown; captchaKey?: unknown }; message?: unknown };
    revision = body.error?.currentRevision;
    issues = body.error?.issues;
    if (Array.isArray(body.error?.takenOptionIds)) taken = body.error.takenOptionIds.filter((x): x is string => typeof x === 'string');
    if (typeof body.error?.captchaKey === 'string') captchaKey = body.error.captchaKey;
    if (body.error?.code) code = body.error.code;
    if (body.error?.message) message = body.error.message;
    else if (typeof body.message === 'string' && /[а-яё]/i.test(body.message)) message = body.message;
  } catch {
    // The body is not JSON; keep the general text.
  }
  if (res.status === 401 && code !== 'INVALID_CREDENTIALS') message = 'Войдите, чтобы продолжить.';
  // A-02 · the server asks to accept the documents first (review P11.7-1, В-2): the person goes to the page where they are accepted.
  if (res.status === 403 && code === 'CONSENT_REQUIRED' && typeof window !== 'undefined' && !window.location.pathname.startsWith('/onboarding')) {
    window.location.assign('/onboarding');
  }
  return new ApiError(res.status, code, message, revision, issues, taken, captchaKey);
}

/**
 * Call to the API from a page. The cookie travels with the request (same origin); the browser adds `Origin`
 * to mutating requests, which the server's CSRF check requires. Throws `ApiError` on any non-2xx answer.
 */
export interface ApiInit {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** The request may finish after the page is closed (leaving the editor). */
  keepalive?: boolean;
}

export async function api<T>(path: string, init: ApiInit = {}): Promise<T> {
  const res = await apiRaw(path, init);
  // Some answers have no body (a status change): there is nothing to read.
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export async function apiRaw(path: string, init: ApiInit = {}): Promise<Response> {
  const hasBody = init.body !== undefined;
  const res = await fetch(`${API_BASE}${path}`, {
    method: init.method ?? 'GET',
    credentials: 'same-origin',
    headers: { accept: 'application/json', ...(hasBody ? { 'content-type': 'application/json' } : {}), ...init.headers },
    ...(init.keepalive ? { keepalive: true } : {}),
    ...(hasBody ? { body: JSON.stringify(init.body) } : {}),
  });
  if (!res.ok) throw await toApiError(res);
  return res;
}

/** Sends a file (multipart): the browser sets the boundary itself, so there is no `content-type` here. */
export async function upload<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json' }, body: form });
  if (!res.ok) throw await toApiError(res);
  return (await res.json()) as T;
}

/** Files up to this size go in one request; larger ones in parts (nginx takes up to 25 МБ per request). */
const DIRECT_LIMIT = 20 * 1024 * 1024;
const PART = 8 * 1024 * 1024;

/**
 * P4.1 · ADR-133 · a file into the media library: a small one in one request, a large one (video on «Плюс» and «Про») in parts of
 * 8 МБ through `/media/sessions`; `onProgress` gets the share sent (0…1).
 */
export async function uploadMedia<T>(file: Blob, name: string, onProgress?: (share: number) => void): Promise<T> {
  if (file.size <= DIRECT_LIMIT) {
    const form = new FormData();
    form.append('file', file, name);
    const made = await upload<T>('/media', form);
    onProgress?.(1);
    return made;
  }
  const started = await fetch(`${API_BASE}/media/sessions`, { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ totalBytes: file.size }) });
  if (!started.ok) throw await toApiError(started);
  const { sessionId } = (await started.json()) as { sessionId: string };
  for (let at = 0; at < file.size; at += PART) {
    const part = await fetch(`${API_BASE}/media/sessions/${encodeURIComponent(sessionId)}`, { method: 'PUT', credentials: 'same-origin', headers: { accept: 'application/json', 'content-type': 'application/octet-stream' }, body: file.slice(at, Math.min(file.size, at + PART)) });
    if (!part.ok) throw await toApiError(part);
    onProgress?.(Math.min(1, (at + PART) / file.size));
  }
  const done = await fetch(`${API_BASE}/media/sessions/${encodeURIComponent(sessionId)}/complete`, { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json' } });
  if (!done.ok) throw await toApiError(done);
  return (await done.json()) as T;
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}

/** Text for the screen from any thrown value. */
export function errorText(e: unknown): string {
  return isApiError(e) ? e.message : 'Не удалось связаться с сервером. Проверьте соединение и повторите.';
}
