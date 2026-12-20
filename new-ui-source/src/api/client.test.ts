import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Freshness contract of the API client's in-flight GET coalescing (see client.ts):
// joins only CONCURRENT identical reads, retains nothing once they settle, hands every caller its own copy,
// and never lets a read issued after a write completed share a read that started before it.

const fetchMock = vi.fn();
let resolvers: Array<(body: unknown) => void> = [];

function pendingResponse() {
  return new Promise<Response>((resolve) => {
    resolvers.push((body) => resolve(new Response(JSON.stringify(body), { status: 200 })));
  });
}

beforeEach(() => {
  vi.resetModules();
  resolvers = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(() => pendingResponse());
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function client() {
  return (await import('./client')).apiClient;
}

describe('apiClient GET coalescing', () => {
  it('joins identical concurrent reads into one network request', async () => {
    const api = await client();
    const a = api.get('/api/content/course/1');
    const b = api.get('/api/content/course/1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    resolvers[0]({ title: 'x' });
    expect(await a).toEqual({ title: 'x' });
    expect(await b).toEqual({ title: 'x' });
  });

  it('retains nothing once settled: the next read hits the network again', async () => {
    const api = await client();
    const first = api.get('/api/content/course/1');
    resolvers[0]({ v: 1 });
    await first;
    const second = api.get('/api/content/course/1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    resolvers[1]({ v: 2 });
    expect(await second).toEqual({ v: 2 });
  });

  it('gives every caller its own copy (callers mutate what they read)', async () => {
    const api = await client();
    const a = api.get<{ n: number }>('/api/content/config/1');
    const b = api.get<{ n: number }>('/api/content/config/1');
    resolvers[0]({ n: 1 });
    const [ra, rb] = await Promise.all([a, b]);
    ra.n = 99;
    expect(rb.n).toBe(1);
  });

  it('a write between two reads stops the later read joining the earlier one', async () => {
    const api = await client();
    const before = api.get('/api/content/course/1');
    const write = api.put('/api/content/course/1', { title: 'new' });
    const after = api.get('/api/content/course/1');
    // read #1, the write, and read #2 are three separate network requests
    expect(fetchMock).toHaveBeenCalledTimes(3);
    resolvers.forEach((r, i) => r({ i }));
    await Promise.all([before, write, after]);
  });

  it('never joins mutating or non-listed GETs', async () => {
    const api = await client();
    api.get('/api/duplicatecourse/1');
    api.get('/api/duplicatecourse/1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a write that bypasses apiClient (writeFetch) also stops later reads joining earlier ones', async () => {
    const { apiClient, writeFetch } = await import('./client');
    apiClient.get('/api/asset/query?limit=10'); // read in flight (request #1)
    const upload = writeFetch('/api/asset', { method: 'POST' }); // direct write (request #2)
    apiClient.get('/api/asset/query?limit=10'); // must NOT join read #1 (request #3)
    expect(fetchMock).toHaveBeenCalledTimes(3);
    resolvers.forEach((r, i) => r({ i }));
    await upload;
  });

  it('the allowlist is anchored: /api/usersomething is not a joined read', async () => {
    const api = await client();
    api.get('/api/usersomething');
    api.get('/api/usersomething');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('callers that pass options keep their own request', async () => {
    const api = await client();
    const controller = new AbortController();
    api.get('/api/content/course/1', { signal: controller.signal });
    api.get('/api/content/course/1', { signal: controller.signal });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
