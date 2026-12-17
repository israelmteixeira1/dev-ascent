import {
  Body,
  ConflictException,
  Controller,
  Get,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Put,
  Query,
} from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  focusUpdateSchema,
  slugSchema,
  tracksSchema,
  type Focus,
  type FocusState,
  type SessionUser,
} from '@devascent/domain';
import tracksJson from '../../../../content/tracks.json';
import { CurrentUser } from '../auth/current-user.decorator';
import { parseBody } from '../common/parse-body';
import { DB, type Db } from '../db/database.module';
import { userFocus } from '../db/schema';

const tracks = new Set(tracksSchema.parse(tracksJson).map((track) => track.slug));
const querySchema = z.strictObject({ track: slugSchema });
function parseTrack(query: unknown): string {
  const { track } = parseBody(querySchema, query);
  if (!tracks.has(track)) throw new NotFoundException('Track not found.');
  return track;
}
export const FOCUS_STORE = Symbol('FOCUS_STORE');
export interface FocusStore {
  get(userId: string, track: string): Promise<FocusState>;
  update(userId: string, track: string, focus: Focus, expectedVersion: number): Promise<FocusState | null>;
}
@Injectable()
export class FocusRepository implements FocusStore {
  constructor(@Inject(DB) private readonly db: Db) {}
  async get(userId: string, track: string): Promise<FocusState> {
    const [row] = await this.db
      .select({ focus: userFocus.focus, version: userFocus.version })
      .from(userFocus)
      .where(and(eq(userFocus.userId, userId), eq(userFocus.track, track)));
    return row ?? { focus: null, version: 0 };
  }
  async update(userId: string, track: string, focus: Focus, expectedVersion: number): Promise<FocusState | null> {
    if (expectedVersion === 0) {
      const [row] = await this.db
        .insert(userFocus)
        .values({ userId, track, focus, version: 1 })
        .onConflictDoNothing({ target: [userFocus.userId, userFocus.track] })
        .returning({ focus: userFocus.focus, version: userFocus.version });
      return row ?? null;
    }
    const [row] = await this.db
      .update(userFocus)
      .set({ focus, version: sql`${userFocus.version} + 1` })
      .where(and(eq(userFocus.userId, userId), eq(userFocus.track, track), eq(userFocus.version, expectedVersion)))
      .returning({ focus: userFocus.focus, version: userFocus.version });
    return row ?? null;
  }
}
@Controller('focus')
export class FocusController {
  constructor(@Inject(FOCUS_STORE) private readonly store: FocusStore) {}
  @Get()
  get(@CurrentUser() user: SessionUser, @Query() query: unknown): Promise<FocusState> {
    return this.store.get(user.id, parseTrack(query));
  }
  @Put()
  async put(@CurrentUser() user: SessionUser, @Query() query: unknown, @Body() body: unknown): Promise<FocusState> {
    const track = parseTrack(query);
    const { focus, expectedVersion } = parseBody(focusUpdateSchema, body);
    const result = await this.store.update(user.id, track, focus, expectedVersion);
    if (!result) throw new ConflictException('Focus version conflict.');
    return result;
  }
}
@Module({ controllers: [FocusController], providers: [{ provide: FOCUS_STORE, useClass: FocusRepository }] })
export class FocusModule {}
