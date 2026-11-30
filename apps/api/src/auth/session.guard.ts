import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SESSION_USER_HEADER } from '@devascent/domain';
import { ApiException } from '../common/api-exception';
import { ALLOW_IDENTITY_BOOTSTRAP, CHECK_OPTIONAL_IDENTITY, IS_PUBLIC } from '../common/public.decorator';
import type { RequestContext } from '../common/request';
import { AppConfig, type Env } from '../config/env';
import { readCookie, SESSION_COOKIE } from './cookies';
import { SessionsService, type SessionAccount } from './sessions.service';

/**
 * Checked on every request, not only at sign-in: removing an id from the configuration cuts
 * access at once, and test-login sessions stop working when the test login is turned off.
 */
export function isAllowedAccount(account: SessionAccount, config: Env): boolean {
  if (account.provider === 'github') return config.allowedGithubIds.has(account.providerUserId);
  return config.testLogin;
}

/** Deny by default: every route needs a valid session unless it is marked @Public(). */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionsService,
    private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    const request = context.switchToHttp().getRequest<RequestContext>();
    const expectedUser = request.headers[SESSION_USER_HEADER];
    const checkOptionalIdentity = this.reflector.getAllAndOverride<boolean | undefined>(CHECK_OPTIONAL_IDENTITY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const token = readCookie(request, SESSION_COOKIE);
    if (isPublic && (!checkOptionalIdentity || (!token && expectedUser === undefined))) return true;
    const bootstrap = this.reflector.getAllAndOverride<boolean | undefined>(ALLOW_IDENTITY_BOOTSTRAP, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (expectedUser === undefined && !bootstrap && token) {
      throw new ApiException(401, 'unauthorized', 'This page is out of date. Reload the page to continue.');
    }
    const account = token ? await this.sessions.findAccount(token) : null;
    if (
      !account ||
      !isAllowedAccount(account, this.config.env) ||
      (expectedUser !== undefined && expectedUser !== account.id)
    ) {
      throw new ApiException(401, 'unauthorized', 'Sign in to continue.');
    }
    request.user = { id: account.id, name: account.name };
    return true;
  }
}
