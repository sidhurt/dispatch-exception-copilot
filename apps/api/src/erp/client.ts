// The copilot's only way into the ERP: HTTP to its /odata endpoints (the boundary rule, brief §5).
// `get` and `list` are free to use; `write` is called only by the executor (src/executor).

export class ErpRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ErpRequestError';
  }
}

const TIMEOUT_MS = 10_000;

type Query = Record<string, string | number | undefined>;
export type Row = Record<string, unknown>;

/** Quote a key value the OData way: O'Neil → 'O''Neil'. */
export const key = (value: string) => `'${value.replaceAll("'", "''")}'`;

export function createErpClient(baseUrl: string, fetchImpl: typeof fetch = fetch) {
  let reads = 0;

  async function send<T>(path: string, init: RequestInit = {}): Promise<T> {
    let res: Response;
    let text: string;
    try {
      res = await fetchImpl(`${baseUrl}/odata/${path}`, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
      text = await res.text();
    } catch (e) {
      // Status 0: no answer. For a write this does NOT mean it didn't happen.
      throw new ErpRequestError(0, 'ERP_UNREACHABLE', `No answer from the ERP: ${(e as Error).message}`);
    }
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      // A 200 we can't read is not a confirmed success either.
      if (res.ok) throw new ErpRequestError(0, 'ERP_BAD_RESPONSE', 'The ERP sent a reply we could not read.');
    }
    if (!res.ok) {
      const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
      throw new ErpRequestError(res.status, err?.code ?? 'UNKNOWN', err?.message ?? `HTTP ${res.status}`);
    }
    return body as T;
  }

  async function get<T = Row>(path: string, query: Query = {}): Promise<T> {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, String(v));
    const qs = params.size ? `?${params}` : '';
    reads += 1;

    return send<T>(`${path}${qs}`);
  }

  return {
    get,
    /** A list endpoint: returns its `value` array. */
    list: async (path: string, query: Query = {}) => (await get<{ value: Row[] }>(path, query)).value,
    /**
     * Call an ERP action. `version` is the ETag the decision was based on; `user` is the approver.
     * Throws ErpRequestError with status 0 when there was no answer, so the outcome is unknown.
     */
    write: (record: string, action: string, opts: { body: Row; version: string; user: string }) =>
      send<Row>(`${record}/${action}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'if-match': opts.version, 'x-user': opts.user },
        body: JSON.stringify(opts.body),
      }),
    /** How many reads this client has made (for the context pack's meta). */
    reads: () => reads,
  };
}

export type ErpClient = ReturnType<typeof createErpClient>;

/** Drop the ERP's version markers: the model doesn't need them. */
export function clean<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clean) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).filter(([k]) => k !== '@odata.etag').map(([k, v]) => [k, clean(v)]),
    ) as T;
  }
  return value;
}
