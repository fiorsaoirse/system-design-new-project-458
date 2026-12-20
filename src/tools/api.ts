// HTTP-клиент инструментов. Запросы идут через gateway внутри сети Compose.
export const gatewayUrl = process.env.GATEWAY_URL ?? "http://gateway:8080";
export async function api(
  path: string,
  method = "GET",
  body?: unknown,
  headers: Record<string, string> = {},
  base = gatewayUrl,
): Promise<{ status: number; data: any }> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined || method === "GET" ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}
