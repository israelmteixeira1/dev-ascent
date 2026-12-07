import { describe, expect, it } from 'vitest';
import { parseEnv } from './env';

const BASE = { DATABASE_URL: 'postgres://localhost/devascent', APP_ORIGIN: 'http://localhost:5173' };
const PROD_BASE = { ...BASE, APP_ORIGIN: 'https://localhost:5173' };
const GITHUB = { GITHUB_CLIENT_ID: '<GITHUB_CLIENT_ID>', GITHUB_CLIENT_SECRET: '<GITHUB_CLIENT_SECRET>' };

describe('parseEnv', () => {
  it('disables interviews by default and requires a valid secret only when enabled', () => {
    expect(parseEnv(BASE).interviewEnabled).toBe(false);
    expect(() => parseEnv({ ...BASE, INTERVIEW_ENABLED: 'true' })).toThrow(/INTERVIEW_DIGEST_KEY/);
    expect(() => parseEnv({ ...BASE, INTERVIEW_ENABLED: 'yes' })).toThrow(/INTERVIEW_ENABLED/);
    expect(() => parseEnv({ ...BASE, INTERVIEW_ENABLED: 'true', INTERVIEW_DIGEST_KEY: 'secret' })).toThrow(
      /INTERVIEW_DIGEST_KEY/,
    );
    expect(
      parseEnv({ ...BASE, INTERVIEW_ENABLED: 'true', INTERVIEW_DIGEST_KEY: 'ab'.repeat(32) }).interviewEnabled,
    ).toBe(true);
  });
  it('accepts only canonical HTTP or HTTPS origins and requires HTTPS in production', () => {
    for (const APP_ORIGIN of ['ftp://example.com', 'null', 'https://example.com/path', 'https://user@example.com']) {
      expect(() => parseEnv({ ...BASE, APP_ORIGIN })).toThrow(/APP_ORIGIN/);
    }
    expect(parseEnv({ ...BASE, APP_ORIGIN: 'http://localhost:5173' }).appOrigin).toBe('http://localhost:5173');
    expect(
      parseEnv({ ...BASE, ...GITHUB, NODE_ENV: 'production', APP_ORIGIN: 'https://localhost:5173' }).appOrigin,
    ).toBe('https://localhost:5173');
    expect(() => parseEnv({ ...BASE, ...GITHUB, NODE_ENV: 'production' })).toThrow(/APP_ORIGIN/);
  });
  it('applies defaults and parses the allowlist', () => {
    const config = parseEnv({ ...BASE, ALLOWED_GITHUB_IDS: '123, 456' });
    expect(config.allowedGithubIds).toEqual(new Set(['123', '456']));
    expect(config).toMatchObject({
      port: 3000,
      nodeEnv: 'development',
      testLogin: false,
      github: null,
      sessionTtlDays: 30,
      appOrigin: 'http://localhost:5173',
    });
  });

  it('refuses the test login in production', () => {
    expect(() => parseEnv({ ...PROD_BASE, ...GITHUB, NODE_ENV: 'production', AUTH_TEST_LOGIN: 'true' })).toThrow(
      /AUTH_TEST_LOGIN/,
    );
  });

  it('requires GitHub credentials in production', () => {
    expect(() => parseEnv({ ...PROD_BASE, NODE_ENV: 'production' })).toThrow(/GITHUB_CLIENT_ID/);
  });

  it('defaults the judge to disabled in every environment, including an omitted or empty NODE_ENV', () => {
    for (const NODE_ENV of [undefined, '', 'development', 'test', 'production']) {
      expect(parseEnv({ ...PROD_BASE, ...GITHUB, NODE_ENV }).judge).toEqual({
        mode: 'disabled',
        pythonBin: null,
        dockerImage: 'python:3.12-slim',
      });
      expect(parseEnv({ ...PROD_BASE, ...GITHUB, NODE_ENV, JUDGE_MODE: '' }).judge.mode).toBe('disabled');
    }
  });

  it('accepts explicit local execution outside production', () => {
    expect(parseEnv({ ...BASE, NODE_ENV: 'development', JUDGE_MODE: 'local' }).judge.mode).toBe('local');
    expect(parseEnv({ ...BASE, NODE_ENV: 'test', JUDGE_MODE: 'local' }).judge.mode).toBe('local');
    expect(parseEnv({ ...BASE, JUDGE_MODE: 'local' }).judge.mode).toBe('local');
  });

  it('retains the configured Python interpreter when disabled', () => {
    expect(parseEnv({ ...BASE, JUDGE_MODE: 'disabled', PYTHON_BIN: 'C:\\Python311\\python.exe' }).judge).toMatchObject({
      mode: 'disabled',
      pythonBin: 'C:\\Python311\\python.exe',
    });
  });

  it('refuses to run the judge without isolation in production', () => {
    expect(() => parseEnv({ ...PROD_BASE, ...GITHUB, NODE_ENV: 'production', JUDGE_MODE: 'local' })).toThrow(
      /Invalid configuration: JUDGE_MODE$/,
    );
  });

  it('runs the judge in Docker in production, with the image it is given', () => {
    const server = { ...PROD_BASE, ...GITHUB, NODE_ENV: 'production', JUDGE_MODE: 'docker' };
    expect(parseEnv(server).judge).toEqual({ mode: 'docker', pythonBin: null, dockerImage: 'python:3.12-slim' });
    expect(parseEnv({ ...server, JUDGE_DOCKER_IMAGE: 'ghcr.io/me/judge@sha256:abc123' }).judge.dockerImage).toBe(
      'ghcr.io/me/judge@sha256:abc123',
    );
  });

  it('refuses an image that would be read as a docker option', () => {
    expect(() => parseEnv({ ...BASE, JUDGE_DOCKER_IMAGE: '--privileged' })).toThrow(/JUDGE_DOCKER_IMAGE/);
    expect(() => parseEnv({ ...BASE, JUDGE_DOCKER_IMAGE: 'python 3' })).toThrow(/JUDGE_DOCKER_IMAGE/);
  });

  it('refuses an unknown judge mode', () => {
    expect(() => parseEnv({ ...BASE, JUDGE_MODE: 'sandbox' })).toThrow(/JUDGE_MODE/);
  });

  it('never echoes values in its errors', () => {
    let message = '';
    try {
      parseEnv({ ...BASE, DATABASE_URL: 'mysql://u:hunter2@x/db' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('hunter2');
  });
});
