import { describe, expect, it, vi } from 'vitest';
import * as runner from './runner';
import * as python from './python';
import { AppConfig, parseEnv } from '../../config/env';
import { JudgeService, JudgeUnavailableError } from './judge.service';

const BASE = { DATABASE_URL: 'postgres://localhost/devascent', APP_ORIGIN: 'http://localhost:5173' };
const problem = { kind: 'function', entrypoint: 'f', comparator: 'equals', timeLimitS: 1 } as const;

describe('judge safety gate', () => {
  it('blocks unvalidated docker execution without falling back to local', async () => {
    const local = vi.spyOn(runner, 'runLocally').mockResolvedValue({ outcome: 'ran', cases: [] });
    const docker = vi.spyOn(runner, 'runInDocker').mockResolvedValue({ outcome: 'ran', cases: [] });
    const interpreter = vi.spyOn(python, 'interpreterFor').mockResolvedValue({ command: 'unused', args: [] });
    try {
      const judge = new JudgeService(new AppConfig(parseEnv({ ...BASE, JUDGE_MODE: 'docker' })));
      await expect(judge.run(problem, [], 'raise RuntimeError("must not execute")')).rejects.toBeInstanceOf(
        JudgeUnavailableError,
      );
      expect(local).not.toHaveBeenCalled();
      expect(docker).not.toHaveBeenCalled();
      expect(interpreter).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });
});
