import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { useInterviewCapability } from './interview-capability';

const mocks = vi.hoisted(() => ({
  api: vi.fn<(path: string, init: { signal: AbortSignal }) => Promise<unknown>>(),
  expire: vi.fn(),
  userId: null as string | null,
}));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  api: mocks.api,
}));
vi.mock('./session', () => ({
  useSession: () => ({ user: mocks.userId === null ? null : { id: mocks.userId }, expire: mocks.expire }),
}));

function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<unknown>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  mocks.api.mockReset();
  mocks.expire.mockReset();
  mocks.userId = 'a';
});

it('ignores a previous account late 401 after switching without remounting', async () => {
  const first = deferred();
  const second = deferred();
  mocks.api.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const { result, rerender } = renderHook(() => useInterviewCapability());
  mocks.userId = 'b';
  rerender();
  expect(result.current.status).toBe('loading');
  await waitFor(() => expect(mocks.api).toHaveBeenCalledTimes(2));
  await act(async () => {
    first.reject(new ApiError(401, 'invalid_request', 'expired'));
    await first.promise.catch(() => undefined);
  });
  expect(mocks.expire).not.toHaveBeenCalled();
  await act(async () => {
    second.resolve({ interviews: false });
    await second.promise;
  });
  expect(result.current.status).toBe('off');
});

it('discards late success and never exposes the prior account status, including A to B to A', async () => {
  const b = deferred();
  const again = deferred();
  mocks.api
    .mockResolvedValueOnce({ interviews: true })
    .mockReturnValueOnce(b.promise)
    .mockReturnValueOnce(again.promise);
  const { result, rerender } = renderHook(() => useInterviewCapability());
  await waitFor(() => expect(result.current.status).toBe('on'));
  mocks.userId = 'b';
  rerender();
  expect(result.current.status).toBe('loading');
  mocks.userId = 'a';
  rerender();
  expect(result.current.status).toBe('loading');
  await act(async () => {
    b.resolve({ interviews: true });
    await b.promise;
  });
  expect(result.current.status).toBe('loading');
  await act(async () => {
    again.resolve({ interviews: false });
    await again.promise;
  });
  expect(result.current.status).toBe('off');
});

it('cancels the old request and ignores its error when signed out', async () => {
  const first = deferred();
  mocks.api.mockReturnValueOnce(first.promise);
  const { result, rerender } = renderHook(() => useInterviewCapability());
  const signal = mocks.api.mock.calls[0]![1].signal;
  mocks.userId = null;
  rerender();
  expect(signal.aborted).toBe(true);
  await act(async () => {
    first.reject(new ApiError(401, 'invalid_request', 'expired'));
    await first.promise.catch(() => undefined);
  });
  expect(mocks.expire).not.toHaveBeenCalled();
  expect(result.current.status).toBe('loading');
  expect(mocks.api).toHaveBeenCalledTimes(1);
});

it('fails closed on errors and malformed responses and retries to off', async () => {
  mocks.api
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce({ interviews: 'yes' })
    .mockResolvedValueOnce({ interviews: false });
  const { result } = renderHook(() => useInterviewCapability());
  await waitFor(() => expect(result.current.status).toBe('error'));
  act(() => result.current.retry());
  await waitFor(() => expect(mocks.api).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.status).toBe('error'));
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.status).toBe('off'));
});

it('expires the current account on 401', async () => {
  mocks.api.mockRejectedValueOnce(new ApiError(401, 'invalid_request', 'expired'));
  renderHook(() => useInterviewCapability());
  await waitFor(() => expect(mocks.expire).toHaveBeenCalledOnce());
});
