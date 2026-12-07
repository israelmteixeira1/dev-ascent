import { createHmac } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Headers,
  Get,
  Query,
  HttpCode,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  BadRequestException,
} from '@nestjs/common';
import { and, count, eq, gt } from 'drizzle-orm';
import { z } from 'zod';
import {
  createInterview,
  createInterviewRequestSchema,
  INTERVIEW_CATALOG,
  isPublishedInterviewQuestionId,
  interviewTransitionRequestSchema,
  saveInterviewResponse,
  saveInterviewResponseRequestSchema,
  transitionInterview,
  type CreateInterviewRequest,
  type Interview,
  type InterviewTransitionRequest,
  type SaveInterviewResponseRequest,
  type SessionUser,
} from '@devascent/domain';
import { AppConfig } from '../config/env';
import { CurrentUser } from '../auth/current-user.decorator';
import { ApiException } from '../common/api-exception';
import { parseBody } from '../common/parse-body';
import { DB, type Db } from '../db/database.module';
import {
  interviewCreationTombstones,
  interviewDigestIdentity,
  interviewReceipts,
  interviews,
  users,
} from '../db/schema';

const INTERVIEW_STORE = Symbol.for('INTERVIEW_STORE');

interface InterviewStore {
  remove(userId: string, id: string): Promise<void>;
  get(userId: string, id: string): Promise<{ id: string; state: Interview }>;
  list(userId: string, after?: string): Promise<{ id: string; state: Interview }[]>;
  insert(userId: string, key: string, input: CreateInterviewRequest): Promise<{ id: string; state: Interview }>;
  save(
    userId: string,
    id: string,
    key: string,
    input: SaveInterviewResponseRequest,
  ): Promise<{ id: string; state: Interview }>;
  transition(
    userId: string,
    id: string,
    key: string,
    input: InterviewTransitionRequest,
  ): Promise<{ id: string; state: Interview }>;
}
@Injectable()
class InterviewRepository implements InterviewStore {
  private readonly digestKey: Buffer;
  constructor(
    @Inject(DB) private readonly db: Db,
    config: AppConfig,
  ) {
    if (!config.env.interviewDigestKey) throw new Error('INTERVIEW_DIGEST_KEY is required for InterviewModule');
    this.digestKey = Buffer.from(config.env.interviewDigestKey, 'hex');
  }
  private async verifyDigestKey(tx: Parameters<Parameters<Db['transaction']>[0]>[0]) {
    const unavailable = () =>
      new ApiException(503, 'invalid_request', 'Interview digest key identity is unavailable or mismatched.');
    // Do not acquire a shared lock before deciding whether initialization needs an
    // exclusive one: competing lock upgrades can deadlock on an unbound identity.
    const [observed] = await tx.select().from(interviewDigestIdentity).where(eq(interviewDigestIdentity.id, 1));
    if (!observed) throw unavailable();
    const [identity] = await tx
      .select()
      .from(interviewDigestIdentity)
      .where(eq(interviewDigestIdentity.id, 1))
      .for(observed.fingerprint === null ? 'update' : 'share');
    if (!identity) throw unavailable();
    const fingerprint = createHmac('sha256', this.digestKey)
      .update('dev-ascent/interview-digest-identity/v1')
      .digest('hex');
    if (identity.fingerprint === null) {
      // A concurrent operator reset must not trigger a shared-to-exclusive upgrade.
      if (observed.fingerprint !== null) throw unavailable();
      const [marker] = await tx
        .select({ key: interviewCreationTombstones.key })
        .from(interviewCreationTombstones)
        .limit(1);
      const [receipt] = await tx.select({ key: interviewReceipts.key }).from(interviewReceipts).limit(1);
      if (marker || receipt) throw unavailable();
      try {
        await tx.update(interviewDigestIdentity).set({ fingerprint }).where(eq(interviewDigestIdentity.id, 1));
      } catch {
        throw unavailable();
      }
    } else if (identity.fingerprint !== fingerprint) throw unavailable();
  }
  private creationKeyDigest(userId: string, key: string) {
    return createHmac('sha256', this.digestKey)
      .update(JSON.stringify(['interview-creation', userId, key]))
      .digest('hex');
  }
  async remove(userId: string, id: string) {
    if (!z.uuid().safeParse(id).success) throw new NotFoundException();
    await this.db.transaction(async (tx) => {
      await this.verifyDigestKey(tx);
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
      const [row] = await tx
        .select({ key: interviews.creationKey })
        .from(interviews)
        .where(and(eq(interviews.id, id), eq(interviews.userId, userId)))
        .for('update');
      if (!row) throw new NotFoundException();
      if (row.key)
        await tx.insert(interviewCreationTombstones).values({ userId, key: this.creationKeyDigest(userId, row.key) });
      await tx.delete(interviews).where(and(eq(interviews.id, id), eq(interviews.userId, userId)));
    });
  }
  async get(userId: string, id: string) {
    if (!z.uuid().safeParse(id).success) throw new NotFoundException();
    return this.db.transaction(async (tx) => {
      await this.verifyDigestKey(tx);
      const [row] = await tx
        .select({ id: interviews.id, state: interviews.state })
        .from(interviews)
        .where(and(eq(interviews.id, id), eq(interviews.userId, userId)));
      if (!row) throw new NotFoundException();
      return row;
    });
  }
  async list(userId: string, after?: string) {
    if (after !== undefined && !z.uuid().safeParse(after).success) throw new BadRequestException();
    return this.db.transaction(async (tx) => {
      await this.verifyDigestKey(tx);
      return tx
        .select({ id: interviews.id, state: interviews.state })
        .from(interviews)
        .where(and(eq(interviews.userId, userId), after ? gt(interviews.id, after) : undefined))
        .orderBy(interviews.id)
        .limit(50);
    });
  }
  async insert(userId: string, key: string, input: CreateInterviewRequest) {
    return this.db.transaction(async (tx) => {
      await this.verifyDigestKey(tx);
      // The account row serializes quota checks and retries for all keys of the same owner.
      const [owner] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
      if (!owner) throw new NotFoundException();
      const [existing] = await tx
        .select()
        .from(interviews)
        .where(and(eq(interviews.userId, userId), eq(interviews.creationKey, key)));
      if (existing) {
        if (existing.creationDurationSeconds !== (input.durationSeconds ?? null))
          throw new ApiException(409, 'invalid_request', 'Idempotency key already used for a different request.');
        return { id: existing.id, state: existing.state };
      }
      const [tombstone] = await tx
        .select()
        .from(interviewCreationTombstones)
        .where(
          and(
            eq(interviewCreationTombstones.userId, userId),
            eq(interviewCreationTombstones.key, this.creationKeyDigest(userId, key)),
          ),
        );
      if (tombstone) throw new ApiException(410, 'not_found', 'This creation key belongs to a deleted interview.');
      const [reserved] = await tx
        .select({ value: count() })
        .from(interviewCreationTombstones)
        .where(eq(interviewCreationTombstones.userId, userId));
      const [total] = await tx.select({ value: count() }).from(interviews).where(eq(interviews.userId, userId));
      // Reserve room for every active interview's eventual tombstone, including legacy rows.
      if (reserved!.value + total!.value >= 1000)
        throw new ApiException(
          409,
          'interview_limit_reached',
          'Creation key limit reached; existing reservations are retained.',
        );
      if (total!.value >= 100)
        throw new ApiException(409, 'interview_limit_reached', 'Interview limit reached; existing data is retained.');
      const state = createInterview(input, new Date().toISOString());
      const [row] = await tx
        .insert(interviews)
        .values({
          userId,
          state,
          creationKey: key,
          creationDurationSeconds: input.durationSeconds ?? null,
        })
        .returning();
      return { id: row!.id, state: row!.state };
    });
  }
  async transition(userId: string, id: string, key: string, input: InterviewTransitionRequest) {
    return this.command(userId, id, key, { operation: 'transition', input });
  }
  async save(userId: string, id: string, key: string, input: SaveInterviewResponseRequest) {
    return this.command(userId, id, key, { operation: 'save', input });
  }
  private async command(
    userId: string,
    id: string,
    key: string,
    command:
      | { operation: 'transition'; input: InterviewTransitionRequest }
      | { operation: 'save'; input: SaveInterviewResponseRequest },
  ) {
    if (!z.uuid().safeParse(id).success) throw new NotFoundException();
    return this.db.transaction(async (tx) => {
      await this.verifyDigestKey(tx);
      const [row] = await tx
        .select()
        .from(interviews)
        .where(and(eq(interviews.id, id), eq(interviews.userId, userId)))
        .for('update');
      if (!row) throw new NotFoundException();
      // Sort object keys recursively while preserving exact strings and array order.
      const canonical = (value: unknown): string => {
        if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
        if (value !== null && typeof value === 'object') {
          return `{${Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
            .join(',')}}`;
        }
        return JSON.stringify(value);
      };
      const digest = createHmac('sha256', this.digestKey)
        .update(canonical({ version: 1, userId, id, key, command }))
        .digest('hex');
      const [receipt] = await tx
        .select()
        .from(interviewReceipts)
        .where(and(eq(interviewReceipts.interviewId, id), eq(interviewReceipts.key, key)));
      if (receipt) {
        if (receipt.digest !== digest)
          throw new ApiException(409, 'invalid_request', 'Idempotency key already used for a different request.');
        return { id, state: row.state };
      }
      // Expire the oldest successful mutation when the bounded operation window fills.
      // The interview row lock serializes lookup, expiry, state update and receipt insertion.
      const [usage] = await tx
        .select({ count: count() })
        .from(interviewReceipts)
        .where(eq(interviewReceipts.interviewId, id));
      if (usage!.count >= 100) {
        const [oldest] = await tx
          .select({ key: interviewReceipts.key })
          .from(interviewReceipts)
          .where(eq(interviewReceipts.interviewId, id))
          .orderBy(interviewReceipts.sequence)
          .limit(1);
        await tx
          .delete(interviewReceipts)
          .where(and(eq(interviewReceipts.interviewId, id), eq(interviewReceipts.key, oldest!.key)));
      }
      let state: Interview;
      try {
        state =
          command.operation === 'transition'
            ? transitionInterview(row.state, command.input, new Date().toISOString())
            : saveInterviewResponse(row.state, command.input, new Date().toISOString());
      } catch (error) {
        if (error instanceof Error && error.message === 'interview_clock_regression')
          throw new ApiException(
            409,
            'invalid_request',
            'The interview clock is ahead of the server. Try again later.',
          );
        if (error instanceof Error && error.message === 'interview_version_conflict')
          throw new ApiException(409, 'invalid_request', 'Interview version conflict.');
        if (error instanceof Error && error.message === 'invalid_interview_transition')
          throw new ApiException(409, 'invalid_request', 'Invalid interview transition.');
        throw error;
      }
      // Reserve space for subsequent timestamp/status changes; never reject a transition
      // because previously accepted answers are large.
      if (command.operation === 'save' && Buffer.byteLength(JSON.stringify(state)) > 1024 * 1024 - 1024)
        throw new ApiException(
          409,
          'interview_limit_reached',
          'Interview storage limit reached; existing data is retained.',
        );
      await tx
        .update(interviews)
        .set({ state })
        .where(and(eq(interviews.id, id), eq(interviews.userId, userId)));
      await tx.insert(interviewReceipts).values({ interviewId: id, key, digest });
      return { id, state };
    });
  }
}
@Controller('interviews')
class InterviewController {
  constructor(@Inject(INTERVIEW_STORE) private readonly store: InterviewStore) {}
  @Get('questions')
  questions() {
    return INTERVIEW_CATALOG;
  }
  @Get()
  list(@CurrentUser() user: SessionUser, @Query('after') after?: string) {
    return this.store.list(user.id, after);
  }
  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentUser() user: SessionUser, @Param('id') id: string) {
    return this.store.remove(user.id, id);
  }
  @Get(':id')
  get(@CurrentUser() user: SessionUser, @Param('id') id: string) {
    return this.store.get(user.id, id);
  }
  @Post()
  create(@CurrentUser() user: SessionUser, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown) {
    if (!key || !/^[a-zA-Z0-9_-]{1,128}$/.test(key)) throw new BadRequestException();
    return this.store.insert(user.id, key, parseBody(createInterviewRequestSchema, body));
  }
  @Post(':id/responses')
  @HttpCode(200)
  save(
    @CurrentUser() user: SessionUser,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    if (!key || !/^[a-zA-Z0-9_-]{1,128}$/.test(key)) throw new BadRequestException();
    const input = parseBody(saveInterviewResponseRequestSchema, body);
    if (!isPublishedInterviewQuestionId(input.questionId)) throw new BadRequestException();
    return this.store.save(user.id, id, key, input);
  }
  @Post(':id/transition')
  @HttpCode(200)
  transition(
    @CurrentUser() user: SessionUser,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    if (!key || !/^[a-zA-Z0-9_-]{1,128}$/.test(key)) throw new BadRequestException();
    return this.store.transition(user.id, id, key, parseBody(interviewTransitionRequestSchema, body));
  }
}
@Module({
  controllers: [InterviewController],
  providers: [{ provide: INTERVIEW_STORE, useClass: InterviewRepository }],
})
export class InterviewModule {}
