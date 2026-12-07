import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';
import { answerMatches, type FunctionCase } from '@devascent/domain';
import { DEFAULT_JUDGE_IMAGE } from '../../config/env';
import { dockerEnv } from './python';
import { dockerRunArgs, runInDocker } from './runner';

function dockerAvailable(): boolean {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

function requireDockerIfRequested(required: boolean, available: boolean): void {
  if (required && !available) throw new Error('Docker is required but the daemon is unavailable (docker info failed).');
}

const dockerIsAvailable = dockerAvailable();

describe('docker availability policy', () => {
  it('requires a working daemon when Docker tests are explicitly required', () => {
    expect(() => requireDockerIfRequested(true, false)).toThrow(/Docker.*unavailable/i);
    expect(() => requireDockerIfRequested(true, true)).not.toThrow();
    expect(() => requireDockerIfRequested(false, false)).not.toThrow();
  });

  it('enforces REQUIRE_DOCKER_TESTS when set', () => {
    const value = process.env.REQUIRE_DOCKER_TESTS;
    if (value !== undefined && value !== '1') {
      throw new Error('REQUIRE_DOCKER_TESTS must be unset or set to 1.');
    }
    requireDockerIfRequested(value === '1', dockerIsAvailable);
  });
});

describe('docker run arguments', () => {
  const args = dockerRunArgs('python:3.12-slim', '/tmp/devascent-judge-x', 'devascent-judge-1');

  it('locks the container down', () => {
    for (const flag of [
      '--rm',
      '--pull=never',
      '--network=none',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--user=65534:65534',
      '--memory=256m',
      '--pids-limit=64',
    ]) {
      expect(args).toContain(flag);
    }
    expect(args).toContain('type=bind,source=/tmp/devascent-judge-x,target=/judge,readonly');
  });

  it('passes none of the server variables into the container', () => {
    expect(args.some((a) => a === '-e' || a.startsWith('--env') || a.startsWith('--privileged'))).toBe(false);
  });

  it('puts the image after every option, so nothing past it is read as one', () => {
    const image = args.indexOf('python:3.12-slim');
    expect(args[0]).toBe('run');
    const options = args.slice(1, image);
    expect(options.every((a, i) => a.startsWith('--') || options[i - 1] === '--mount')).toBe(true);
    expect(args.slice(image + 1)).toEqual(['-I', '-B', '/judge/harness.py']);
  });
});

describe('docker client environment', () => {
  it('keeps what the client needs to reach the daemon, and no secret', () => {
    expect(
      dockerEnv({
        PATH: '/usr/bin',
        HOME: '/home/a',
        DOCKER_HOST: 'unix:///run/user/1000/docker.sock',
        XDG_RUNTIME_DIR: '/run/user/1000',
        DATABASE_URL: '<DATABASE_URL>',
        GITHUB_CLIENT_SECRET: '<SECRET>',
      }),
    ).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/a',
      DOCKER_HOST: 'unix:///run/user/1000/docker.sock',
      XDG_RUNTIME_DIR: '/run/user/1000',
    });
  });
});

const judgeContainers = () =>
  execFileSync('docker', ['ps', '--all', '--filter', 'name=devascent-judge-', '--format', '{{.Names}}'], {
    encoding: 'utf8',
  }).trim();

const PROBLEM = { kind: 'function', entrypoint: 'two_sum', timeLimitMs: 1_000 } as const;
const CASES: FunctionCase[] = [{ name: 'pair', args: [[2, 7, 11, 15], 9], expected: [0, 1] }];
const docker = { command: 'docker', image: DEFAULT_JUDGE_IMAGE };
const run = (source: string, image = docker.image) =>
  runInDocker({ ...docker, image }, { ...PROBLEM, cases: CASES, source });

// Only run these infrastructure checks on a machine with a working Docker daemon.
// This does not enable JudgeService or establish that the sandbox is safe for hostile code.
describe.runIf(dockerIsAvailable)('docker runner', { timeout: 60_000 }, () => {
  beforeAll(() => {
    execFileSync('docker', ['pull', '--quiet', DEFAULT_JUDGE_IMAGE], { stdio: 'ignore', timeout: 240_000 });
  }, 250_000);

  it('runs a solution and judges it', async () => {
    const source = 'def two_sum(nums, target):\n    return [1, 0]\n';
    const result = await run(source);
    expect(result).toMatchObject({ outcome: 'ran', cases: [{ outcome: 'returned', actual: [1, 0] }] });
    if (result.outcome !== 'ran' || result.cases[0]?.outcome !== 'returned') throw new Error('Expected a result');
    expect(answerMatches('unordered', CASES[0]!.expected, result.cases[0].actual)).toBe(true);
  });

  it('gives the solution no network, no writes and no privileged user', async () => {
    const source = `
import os, socket

def two_sum(nums, target):
    facts = [os.getuid()]
    try:
        socket.create_connection(("1.1.1.1", 53), timeout=2).close()
        facts.append("network")
    except OSError:
        facts.append("no network")
    try:
        open("/judge/written.txt", "w").close()
        facts.append("writable")
    except OSError:
        facts.append("read-only")
    return facts
`;
    const result = await run(source);
    expect(result).toMatchObject({
      outcome: 'ran',
      cases: [{ outcome: 'returned', actual: [65534, 'no network', 'read-only'] }],
    });
  });

  it('stops a solution that never ends and removes its container', async () => {
    const source = 'def two_sum(nums, target):\n    while True:\n        pass\n';
    const result = await run(source);
    expect(result).toMatchObject({ outcome: 'ran', cases: [{ outcome: 'timeout' }] });
    // docker kill and --rm finish a moment after the run returns.
    await expect.poll(judgeContainers, { timeout: 15_000, interval: 250 }).toBe('');
  });

  it('reports a missing image instead of pulling it', async () => {
    const result = await run('def two_sum(nums, target):\n    return [0, 1]\n', 'devascent/no-such-image:0');
    expect(result.outcome).toBe('judge-error');
    if (result.outcome !== 'judge-error') throw new Error('Expected a missing-image error');
    expect(result.error).toMatch(/no-such-image|No such image/i);
  });
});
