import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  problemsQuerySchema,
  recordAttemptRequestSchema,
  runSolutionRequestSchema,
  type ArenaProblem,
  type ProblemAttempt,
  type ProblemSummary,
  type RunReport,
  type SessionUser,
} from '@devascent/domain';
import { CurrentUser } from '../auth/current-user.decorator';
import { parseBody } from '../common/parse-body';
import { ArenaService } from './arena.service';

/** Each run starts a Python process: far fewer than the API's default limit. */
const RUN_RATE_LIMIT = { default: { limit: 30, ttl: 60_000 } };
const historyQuery = z
  .object({
    cursor: z.uuid().optional(),
    limit: z
      .string()
      .regex(/^(?:[1-9]|[1-4][0-9]|50)$/)
      .transform(Number)
      .optional(),
  })
  .strict();

@Controller('arena')
export class ArenaController {
  constructor(private readonly arena: ArenaService) {}

  @Get('problems')
  @Header('Cache-Control', 'private, no-store')
  problems(@CurrentUser() user: SessionUser, @Query() query: unknown): Promise<ProblemSummary[]> {
    return this.arena.problems(user.id, parseBody(problemsQuerySchema, query).track);
  }

  @Get('problems/:slug')
  @Header('Cache-Control', 'private, no-store')
  problem(@CurrentUser() user: SessionUser, @Param('slug') slug: string): Promise<ArenaProblem> {
    return this.arena.problem(user.id, slug);
  }

  @Post('problems/:slug/run')
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(200)
  @Throttle(RUN_RATE_LIMIT)
  run(@Param('slug') slug: string, @Body() body: unknown): Promise<RunReport> {
    return this.arena.run(slug, parseBody(runSolutionRequestSchema, body).source);
  }

  @Get('problems/:slug/attempts')
  @Header('Cache-Control', 'private, no-store')
  attempts(@CurrentUser() user: SessionUser, @Param('slug') slug: string, @Query() query: unknown) {
    const parsed = parseBody(historyQuery, query);
    return this.arena.attempts(user.id, slug, parsed.cursor, parsed.limit ?? 50);
  }

  @Post('problems/:slug/attempts')
  @Header('Cache-Control', 'private, no-store')
  recordAttempt(
    @CurrentUser() user: SessionUser,
    @Param('slug') slug: string,
    @Body() body: unknown,
  ): Promise<ProblemAttempt> {
    return this.arena.recordAttempt(user.id, slug, parseBody(recordAttemptRequestSchema, body));
  }
}
