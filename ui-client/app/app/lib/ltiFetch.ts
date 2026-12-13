export async function ltiFetch<T>(
  url: string,
  ltik: string | null,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers || {});
  headers.set("Content-Type", "application/json");
  if (ltik) {
    headers.set("Authorization", `Bearer ${ltik}`);
  }

  const res = await fetch(url, {
    ...options,
    headers,
  });

  if (!res.ok) {
    const errorText = await res.text().catch(() => "Request failed");
    throw new Error(errorText || `HTTP ${res.status}`);
  }

  return res.json();
}
