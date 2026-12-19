const DEFAULT_API_BASE = '';

export function normalizeApiBaseUrl(value: string | null | undefined): string {
  const raw = (value || '').trim();
  if (!raw) return DEFAULT_API_BASE;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('VITE_API_BASE_URL musi być pełnym adresem HTTPS backendu.');
  }

  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('VITE_API_BASE_URL musi zawierać wyłącznie adres HTTP(S) backendu.');
  }

  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname}`;
}

/**
 * Resolves an API path against the optional separately hosted backend.
 * Without VITE_API_BASE_URL it keeps same-origin /api routing for local
 * Express development and deployments that serve both frontend and API.
 */
export function resolveApiUrl(
  endpoint: string,
  baseUrl: string | null | undefined = import.meta.env?.VITE_API_BASE_URL
): string {
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  if (!path.startsWith('/api/')) {
    throw new Error('Dozwolone są wyłącznie ścieżki API zaczynające się od /api/.');
  }

  const base = normalizeApiBaseUrl(baseUrl);
  if (!base) return path;

  const normalizedPath = path.replace(/^\/+/, '');
  const baseWithSlash = `${base}/`;
  return new URL(normalizedPath, baseWithSlash).toString();
}

export function apiFetch(endpoint: string, init?: RequestInit): Promise<Response> {
  return fetch(resolveApiUrl(endpoint), init);
}
