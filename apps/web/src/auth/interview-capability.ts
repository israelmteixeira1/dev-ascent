import { useLayoutEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { useSession } from './session';

export function useInterviewCapability() {
  const { expire, user } = useSession();
  const userId = user?.id;
  const [identity, setIdentity] = useState({ userId, generation: 0 });
  const generation = identity.userId === userId ? identity.generation : identity.generation + 1;
  if (identity.userId !== userId) setIdentity({ userId, generation });
  const [state, setState] = useState<{ generation: number; attempt: number; status: 'on' | 'off' | 'error' }>();
  const [attempt, setAttempt] = useState(0);
  useLayoutEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    api<unknown>('/api/capabilities', { signal: controller.signal }).then(
      (result) => {
        if (controller.signal.aborted) return;
        if (
          typeof result !== 'object' ||
          result === null ||
          !('interviews' in result) ||
          typeof result.interviews !== 'boolean'
        ) {
          setState({ generation, attempt, status: 'error' });
        } else setState({ generation, attempt, status: result.interviews ? 'on' : 'off' });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) expire();
        else setState({ generation, attempt, status: 'error' });
      },
    );
    return () => controller.abort();
  }, [attempt, expire, userId, generation]);
  return {
    status: userId && state?.generation === generation && state.attempt === attempt ? state.status : 'loading',
    retry: () => {
      setAttempt((n) => n + 1);
    },
  };
}
