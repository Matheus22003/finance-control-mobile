import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  network: vi.fn(),
  connected: true as boolean,
  reachable: true as boolean,
}));

vi.mock('expo-network', () => ({ getNetworkStateAsync: state.network }));

import { checkBffReachable, checkOnline, systemHasNetwork } from './network';

function jsonResponse(body: unknown, status = 200) {
  return Response.json(body, { status });
}

beforeEach(() => {
  state.connected = true;
  state.reachable = true;
  state.network.mockReset();
  state.network.mockImplementation(async () => ({ isConnected: state.connected, isInternetReachable: state.reachable }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('offline network detection', () => {
  it('reports offline when the device has no active network', async () => {
    state.connected = false;
    expect(await systemHasNetwork()).toBe(false);
  });

  it('reports offline when the device says the internet is not reachable', async () => {
    state.reachable = false;
    expect(await systemHasNetwork()).toBe(false);
  });

  it('falls back to the real server check when the system signal is unavailable', async () => {
    state.network.mockRejectedValue(new Error('módulo indisponível'));
    expect(await systemHasNetwork()).toBe(true);
  });

  it('treats a healthy /health response as online', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ status: 'Healthy' }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await checkBffReachable()).toBe(true);
    const [url, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toMatch(/\/health$/);
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>)['skip_zrok_interstitial']).toBe('true');
  });

  it('treats a non-2xx /health response as offline', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ detail: 'fora' }, 503)));
    expect(await checkBffReachable()).toBe(false);
  });

  it('treats a network failure as offline', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Network request failed'); }));
    expect(await checkBffReachable()).toBe(false);
  });

  it('treats a server that does not answer in time as offline', async () => {
    vi.useFakeTimers();
    let aborted = false;
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => { aborted = true; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
    })));
    const pending = checkBffReachable();
    await vi.advanceTimersByTimeAsync(4000);
    expect(await pending).toBe(false);
    expect(aborted).toBe(true);
  });

  it('is online only when both the device signal and the server agree', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ status: 'Healthy' })));
    expect(await checkOnline()).toBe(true);

    state.connected = false;
    const fetchMock = vi.fn(async () => jsonResponse({ status: 'Healthy' }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await checkOnline()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
