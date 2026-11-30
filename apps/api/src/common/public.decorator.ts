import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'devascent:isPublic';

/** Every route is private by default; only routes marked with @Public() answer without a session. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** A public endpoint that must honor an expected identity when one is supplied. */
export const CHECK_OPTIONAL_IDENTITY = 'devascent:checkOptionalIdentity';
export const CheckOptionalIdentity = () => SetMetadata(CHECK_OPTIONAL_IDENTITY, true);

/** Session discovery may omit the expected identity, but validates one if supplied. */
export const ALLOW_IDENTITY_BOOTSTRAP = 'devascent:allowIdentityBootstrap';
export const AllowIdentityBootstrap = () => SetMetadata(ALLOW_IDENTITY_BOOTSTRAP, true);
