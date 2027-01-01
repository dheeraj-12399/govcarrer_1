export interface SafeApiResult<T = unknown> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
  code?: string;
  isHtml: boolean;
  isTimeout: boolean;
}

const FRIENDLY_FALLBACK = 'Career discovery is temporarily unavailable. Please try again.';

export function looksLikeHtml(text: string): boolean {
  const trimmed = text.trim().slice(0, 120).toLowerCase();
  return (
    trimmed.startsWith('<!doctype html') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<head') ||
    trimmed.startsWith('<body') ||
    (trimmed.startsWith('<') && trimmed.includes('</'))
  );
}

/**
 * Safely parses any HTTP fetch Response without blindly calling response.json().
 * Detects HTML error/SPA fallback pages, empty bodies, and malformed JSON.
 */
export async function safeParseJsonResponse<T = unknown>(
  res: Response,
  fallbackError = FRIENDLY_FALLBACK
): Promise<SafeApiResult<T>> {
  const status = res.status;
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  let rawText = '';
  try {
    rawText = await res.text();
  } catch {
    return {
      ok: false,
      status,
      data: null,
      error: fallbackError,
      code: 'read_failed',
      isHtml: false,
      isTimeout: false,
    };
  }

  const trimmed = rawText.trim();
  const isHtml = contentType.includes('text/html') || (trimmed.length > 0 && looksLikeHtml(trimmed));

  if (isHtml) {
    return {
      ok: false,
      status,
      data: null,
      error: fallbackError,
      code: status === 504 || status === 502 ? 'gateway_timeout' : 'unexpected_html_response',
      isHtml: true,
      isTimeout: status === 504 || status === 502,
    };
  }

  if (!trimmed) {
    return {
      ok: false,
      status,
      data: null,
      error: fallbackError,
      code: 'empty_response',
      isHtml: false,
      isTimeout: status === 504,
    };
  }

  if (contentType && !contentType.includes('application/json') && !contentType.includes('+json')) {
    // Still attempt parse only if it clearly looks like a JSON object/array
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
      return {
        ok: false,
        status,
        data: null,
        error: fallbackError,
        code: 'unexpected_content_type',
        isHtml: false,
        isTimeout: false,
      };
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      status,
      data: null,
      error: fallbackError,
      code: 'invalid_json',
      isHtml: false,
      isTimeout: false,
    };
  }

  if (!res.ok) {
    const errObj =
      parsed && typeof parsed === 'object' ? (parsed as { error?: unknown; code?: unknown }) : null;
    const msg =
      typeof errObj?.error === 'string' && errObj.error.trim().length > 0
        ? errObj.error.trim()
        : fallbackError;
    return {
      ok: false,
      status,
      data: null,
      error: msg,
      code: typeof errObj?.code === 'string' ? errObj.code : `http_${status}`,
      isHtml: false,
      isTimeout: status === 504 || status === 408,
    };
  }

  return {
    ok: true,
    status,
    data: parsed as T,
    error: null,
    isHtml: false,
    isTimeout: false,
  };
}

export async function safeFetchJson<T = unknown>(
  input: string,
  init?: RequestInit & { timeoutMs?: number; fallbackError?: string }
): Promise<SafeApiResult<T>> {
  const timeoutMs = init?.timeoutMs ?? 32_000;
  const fallbackError = init?.fallbackError ?? FRIENDLY_FALLBACK;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const { timeoutMs: _t, fallbackError: _f, ...fetchInit } = init || {};
    const res = await fetch(input, {
      ...fetchInit,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(fetchInit.headers || {}),
      },
    });
    return await safeParseJsonResponse<T>(res, fallbackError);
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: isAbort ? 504 : 0,
      data: null,
      error: fallbackError,
      code: isAbort ? 'request_timeout' : 'network_error',
      isHtml: false,
      isTimeout: isAbort,
    };
  } finally {
    window.clearTimeout(timer);
  }
}
