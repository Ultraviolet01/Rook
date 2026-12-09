export type FetchLike = typeof fetch;

export class HttpError extends Error {
  constructor(public status: number, public url: string, body: string) {
    super(`HTTP ${status} from ${url}: ${body.slice(0, 300)}`);
  }
}

export async function getJson(f: FetchLike, url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await f(url, { headers: { accept: "application/json", ...headers } });
  const text = await res.text();
  if (!res.ok) throw new HttpError(res.status, url, text);
  return JSON.parse(text);
}
