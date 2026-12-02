export interface ApiOut<T = unknown> {
  status: number;
  data: T;
}

async function request<T = unknown>(
  path: string,
  method?: string,
  body?: unknown,
): Promise<ApiOut<T>> {
  const init: RequestInit | undefined = method
    ? { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }
    : undefined;
  const res = await fetch(path, init);
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

export const apiGet = <T = unknown>(path: string) => request<T>(path);
export const apiPost = <T = unknown>(path: string, body: unknown) => request<T>(path, "POST", body);
export const apiDelete = <T = unknown>(path: string) => request<T>(path, "DELETE", {});

export function apiMessage(out: ApiOut | null, fallback: string): string {
  const data = out?.data as { reasons?: unknown; error?: unknown } | undefined;
  if (Array.isArray(data?.reasons) && data.reasons.length > 0) {
    return (data.reasons as unknown[]).map(String).join("; ");
  }
  if (typeof data?.error === "string") return data.error;
  return fallback;
}
