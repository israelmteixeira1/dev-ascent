import type { Focus, FocusState } from '@devascent/domain';
import type { FocusStore } from '../focus/focus.module';

export class FakeFocusStore implements FocusStore {
  private readonly rows = new Map<string, FocusState>();
  get(userId: string, track: string): Promise<FocusState> {
    return Promise.resolve(this.rows.get(JSON.stringify([userId, track])) ?? { focus: null, version: 0 });
  }
  update(userId: string, track: string, focus: Focus, expectedVersion: number): Promise<FocusState | null> {
    const key = JSON.stringify([userId, track]);
    const current = this.rows.get(key) ?? { focus: null, version: 0 };
    if (current.version !== expectedVersion) return Promise.resolve(null);
    const next = { focus, version: current.version + 1 };
    this.rows.set(key, next);
    return Promise.resolve(next);
  }
}
