import { z } from "zod";
import { json, one, type Db, type Queryable } from "../../db/db.js";
import { ApiError } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { emit } from "../../platform/outbox.js";
import type { Role } from "../../http/userAuth.js";
import type { UsageService } from "../usage/service.js";

export const CONSENT_KINDS = ["terms", "audio_storage", "model_improvement", "marketing"] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

export const ConsentSchema = z.object({
  kind: z.enum(CONSENT_KINDS),
  granted: z.boolean(),
  policy_version: z.string().min(1).max(40),
});

const isIanaZone = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export const ProfilePatchSchema = z
  .object({
    display_name: z.string().trim().min(1).max(80),
    // Birth year is checked and never stored: only the fact that the learner is 18 or over is kept.
    birth_year: z.number().int().min(1900).max(2100),
    timezone: z.string().refine(isIanaZone, "not an IANA time zone"),
    country: z.string().regex(/^[A-Za-z]{2}$/),
    goal: z.enum(["ielts", "interview", "everyday"]),
    exam_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable(),
    target_band: z
      .number()
      .min(4)
      .max(9)
      .refine((b) => Number.isInteger(b * 2))
      .nullable(),
    first_language: z.string().max(40),
    accent_group: z.string().max(40),
    target_variety: z.enum(["international", "us", "uk"]),
    voice_accent: z.string().max(40).nullable(),
    daily_minutes: z.number().int().min(5).max(120),
    reminder_hour: z.number().int().min(0).max(23).nullable(),
    preferences: z.record(z.string(), z.unknown()),
    onboarding_done: z.boolean(),
  })
  .partial()
  .strict();
export type ProfilePatch = z.infer<typeof ProfilePatchSchema>;

export const ADULT_AGE = 18;

/** Neutral age check (Global-readiness 3): the year is compared and dropped. */
export function isAdult(birthYear: number, now: Date): boolean {
  // Born in year Y, the learner is at least (now.year - Y - 1) years old; count them adult only when
  // even their latest possible birthday in that year makes them 18.
  return now.getUTCFullYear() - birthYear - 1 >= ADULT_AGE;
}

export interface UserRow {
  id: string;
  email: string | null;
  display_name: string | null;
  role: Role;
  timezone: string | null;
  country: string | null;
  adult_confirmed: boolean;
  target_variety: string;
  voice_accent: string | null;
  reminder_hour: number | null;
  deleted_at: Date | null;
}

export interface ProfileRow {
  goal: string | null;
  exam_date: string | null;
  target_band: number | null;
  cefr: string | null;
  first_language: string | null;
  accent_group: string | null;
  preferences: Record<string, unknown>;
  daily_minutes: number;
  next_plan: unknown;
  onboarding_done: boolean;
}

export class UsersService {
  constructor(
    private readonly db: Db,
    private readonly usage: UsageService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** First authenticated call creates the user's row (the Supabase auth user id is our user id). */
  async ensure(userId: string, email: string | null): Promise<UserRow> {
    // A deleted (or deleting) account stays as delete_user left it: no email or profile comes back.
    const gone = await one<{ deleted_at: Date | null }>(
      this.db,
      "select deleted_at from users where id = $1",
      [userId],
    );
    if (gone?.deleted_at) throw new ApiError(410, "account_deleted", "This account is being deleted");
    await this.db.query(
      `insert into users (id, email) values ($1, $2)
       on conflict (id) do update set email = coalesce(excluded.email, users.email) where users.deleted_at is null`,
      [userId, email],
    );
    await this.db.query("insert into learner_profiles (user_id) values ($1) on conflict do nothing", [
      userId,
    ]);
    const u = await this.get(userId);
    if (u.deleted_at) throw new ApiError(410, "account_deleted", "This account is being deleted");
    return u;
  }

  async get(userId: string, q: Queryable = this.db): Promise<UserRow> {
    const u = await one<UserRow>(q, "select * from users where id = $1", [userId]);
    if (!u) throw new ApiError(404, "user_not_found", "No such user");
    return u;
  }

  async role(userId: string): Promise<Role | null> {
    const r = await one<{ role: Role; deleted_at: Date | null }>(
      this.db,
      "select role, deleted_at from users where id = $1",
      [userId],
    );
    return r && !r.deleted_at ? r.role : null;
  }

  async profile(userId: string, q: Queryable = this.db): Promise<ProfileRow> {
    const p = await one<ProfileRow>(
      q,
      "select goal, to_char(exam_date, 'YYYY-MM-DD') as exam_date, target_band, cefr, first_language, accent_group, preferences, daily_minutes, next_plan, onboarding_done from learner_profiles where user_id = $1",
      [userId],
    );
    if (!p) throw new ApiError(404, "user_not_found", "No such user");
    return p;
  }

  /** Latest decision per consent kind. */
  async consents(userId: string, q: Queryable = this.db): Promise<Record<ConsentKind, boolean>> {
    const { rows } = await q.query<{ kind: ConsentKind; granted: boolean }>(
      "select distinct on (kind) kind, granted from consents where user_id = $1 order by kind, created_at desc, id desc",
      [userId],
    );
    const out = { terms: false, audio_storage: false, model_improvement: false, marketing: false };
    for (const r of rows) out[r.kind] = r.granted;
    return out;
  }

  async me(userId: string) {
    const [u, p, consents, balance] = await Promise.all([
      this.get(userId),
      this.profile(userId),
      this.consents(userId),
      this.usage.balance(this.db, userId),
    ]);
    return {
      id: u.id,
      email: u.email,
      display_name: u.display_name,
      role: u.role,
      timezone: u.timezone,
      country: u.country,
      adult_confirmed: u.adult_confirmed,
      target_variety: u.target_variety,
      voice_accent: u.voice_accent,
      reminder_hour: u.reminder_hour,
      profile: {
        goal: p.goal,
        exam_date: p.exam_date,
        target_band: p.target_band,
        cefr: p.cefr,
        first_language: p.first_language,
        accent_group: p.accent_group,
        daily_minutes: p.daily_minutes,
        preferences: p.preferences,
        onboarding_done: p.onboarding_done,
      },
      consents,
      plan: {
        code: balance.entitlement.plan_code,
        status: balance.entitlement.status,
        provider: balance.entitlement.provider,
        period_end: balance.entitlement.period_end,
      },
      minutes: {
        remaining_seconds: balance.remainingSeconds,
        used_seconds: balance.usedSeconds,
        allowance_seconds: balance.allowanceSeconds,
        period_end: balance.period.end,
      },
    };
  }

  async patchProfile(userId: string, patch: ProfilePatch): Promise<void> {
    await this.db.tx(async (q) => {
      if (patch.birth_year !== undefined) {
        // Under 18 is blocked everywhere until a verified parental-consent flow exists (HLD security).
        if (!isAdult(patch.birth_year, this.now())) {
          throw new ApiError(403, "under_age", "You need to be 18 or over to use the tutor for now");
        }
        await q.query("update users set adult_confirmed = true where id = $1", [userId]);
      }
      const userCols: [string, unknown][] = [];
      for (const k of [
        "display_name",
        "timezone",
        "target_variety",
        "voice_accent",
        "reminder_hour",
      ] as const) {
        if (patch[k] !== undefined) userCols.push([k, patch[k]]);
      }
      if (patch.country) userCols.push(["country", patch.country.toUpperCase()]);
      if (userCols.length) {
        const sets = userCols.map(([k], i) => `${k} = $${i + 2}`).join(", ");
        await q.query(`update users set ${sets} where id = $1`, [userId, ...userCols.map(([, v]) => v)]);
      }
      const profCols: [string, unknown, string][] = [];
      for (const k of [
        "goal",
        "exam_date",
        "target_band",
        "first_language",
        "accent_group",
        "daily_minutes",
        "onboarding_done",
      ] as const) {
        if (patch[k] !== undefined) profCols.push([k, patch[k], ""]);
      }
      if (patch.preferences !== undefined) profCols.push(["preferences", json(patch.preferences), "::jsonb"]);
      if (profCols.length) {
        const sets = profCols.map(([k, , cast], i) => `${k} = $${i + 2}${cast}`).join(", ");
        await q.query(`update learner_profiles set ${sets} where user_id = $1`, [
          userId,
          ...profCols.map(([, v]) => v),
        ]);
      }
    });
  }

  /**
   * Append the decision; when a consent flips from granted to withdrawn, emit consent.changed in the
   * same transaction so apply_consent_change cleans up (Edge-case review 6). Marketing suppression is
   * immediate: it is read from the latest row.
   */
  async setConsent(
    userId: string,
    c: z.infer<typeof ConsentSchema>,
  ): Promise<{ id: string; kind: ConsentKind; granted: boolean }> {
    return this.db.tx(async (q) => {
      const before = (await this.consents(userId, q))[c.kind];
      const id = newId();
      await q.query(
        "insert into consents (id, user_id, kind, granted, policy_version) values ($1, $2, $3, $4, $5)",
        [id, userId, c.kind, c.granted, c.policy_version],
      );
      if (before && !c.granted) {
        await emit(q, "consent.changed", userId, { user_id: userId, kind: c.kind, consent_id: id, pass: 1 });
      }
      return { id, kind: c.kind, granted: c.granted };
    });
  }

  async registerPushToken(userId: string, token: string, platform: "ios" | "android" | "web"): Promise<void> {
    await this.db.query(
      "insert into push_tokens (token, user_id, platform) values ($1, $2, $3) on conflict (token) do update set user_id = excluded.user_id, platform = excluded.platform",
      [token, userId, platform],
    );
  }

  /**
   * Forget a phone's token, so the server stops sending to it. Holding the token is what proves the
   * phone, the same as registering it, so the row goes whichever account it was last linked to.
   */
  async unregisterPushToken(token: string): Promise<void> {
    await this.db.query("delete from push_tokens where token = $1", [token]);
  }

  async requestExport(userId: string): Promise<{ job_id: string }> {
    return this.db.tx(async (q) => {
      const open = await one<{ id: string }>(
        q,
        "select id from data_exports where user_id = $1 and status = 'requested' and created_at > now() - interval '1 day'",
        [userId],
      );
      if (open) return { job_id: open.id };
      const id = newId();
      await q.query("insert into data_exports (id, user_id, status) values ($1, $2, 'requested')", [
        id,
        userId,
      ]);
      await emit(q, "user.export_requested", userId, { user_id: userId, export_id: id });
      return { job_id: id };
    });
  }

  /** Mark the account and start delete_user; sign-in stops working at once (role lookup ignores it). */
  async requestDeletion(userId: string): Promise<{ job_id: string }> {
    return this.db.tx(async (q) => {
      const r = await q.query("update users set deleted_at = now() where id = $1 and deleted_at is null", [
        userId,
      ]);
      if (r.rowCount > 0) await emit(q, "user.deletion_requested", userId, { user_id: userId });
      return { job_id: userId };
    });
  }
}
