import type { Sql } from "../db.ts";
import type { OwnedProject } from "../projects.ts";
import { type StripeCharge, type StripeDispute, StripeError, type StripeReader } from "./client.ts";
import { decryptKey, encryptKey } from "./crypto.ts";
import { rateFor } from "./fx.ts";

const DAY_MS = 86_400_000;

/** How far back each kind of sync reads. */
export const SYNC_DAYS = { connect: 30, hourly: 35, daily: 90, manual: 90 } as const;

/** What `sync_error` holds once Stripe has refused a stored key. */
export const KEY_REJECTED = "key_rejected";

/** A problem the owner can act on. The message is shown to them as is, and never contains a key. */
export class StripeConnectError extends Error {}

export type StripeConnection = {
  keyLast4: string;
  connectedAt: Date;
  /** Null while the first import is still running. */
  lastSyncedAt: Date | null;
  /** True once Stripe has refused the key; the owner must supply a new one. */
  keyRejected: boolean;
};

/** The only fields of a payment that are ever stored. */
export type StoredPayment = {
  chargeId: string;
  createdAt: Date;
  currency: string;
  amount: number;
  amountRefunded: number;
};

/**
 * The single place a Stripe charge is read. It returns exactly the stored fields, so a
 * customer's name, email or card cannot reach the database or a log. Returns null for
 * anything that is not a successful, captured payment in the accepted mode.
 */
export function mapCharge(charge: StripeCharge, allowTest = false): StoredPayment | null {
  if (charge.status !== "succeeded" || charge.paid !== true || charge.captured !== true) {
    return null;
  }
  if (charge.livemode !== true && !allowTest) return null;
  const currency = String(charge.currency).toUpperCase();
  const amount = Number(charge.amount_captured ?? charge.amount);
  const amountRefunded = Number(charge.amount_refunded ?? 0);
  if (typeof charge.id !== "string" || !/^[A-Z]{3}$/.test(currency)) return null;
  if (!Number.isSafeInteger(amount) || amount < 0) return null;
  if (!Number.isSafeInteger(amountRefunded) || amountRefunded < 0) return null;
  const created = new Date(Number(charge.created) * 1000);
  if (Number.isNaN(created.getTime())) return null;
  return { chargeId: charge.id, createdAt: created, currency, amount, amountRefunded };
}

/** Dispute states in which Stripe has taken the money back from the account. */
const FUNDS_WITHDRAWN = new Set(["needs_response", "under_review", "lost"]);

/**
 * The amount each disputed charge has lost. A dispute that was won, or an inquiry
 * that never withdrew funds, maps its charge to zero so an earlier amount is cleared.
 */
export function mapDisputes(disputes: StripeDispute[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const d of disputes) {
    const chargeId = typeof d.charge === "string" ? d.charge : d.charge?.id;
    const amount = Number(d.amount);
    if (typeof chargeId !== "string" || !Number.isSafeInteger(amount) || amount < 0) continue;
    const lost = FUNDS_WITHDRAWN.has(d.status) ? amount : 0;
    out.set(chargeId, (out.get(chargeId) ?? 0) + lost);
  }
  return out;
}

export type SyncOutcome =
  /** Read and stored. */
  | "synced"
  /** Stripe refused the key; the connection waits for a new one. */
  | "rejected"
  /** Stripe could not be reached; the next run tries again. */
  | "failed"
  /** Not connected, already marked as rejected, or changed while it was being read. */
  | "skipped"
  /** A new connection whose payments already belong to another project; it was removed. */
  | "taken";

const isUniqueViolation = (err: unknown) =>
  typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";

const TAKEN = "That Stripe account is already connected to a project. Disconnect it there first.";

/**
 * Verified revenue: holds members' read-only Stripe keys and reads their payments.
 * The plain key exists only inside `connect` and `sync`, and is passed only to the reader.
 */
export class StripeService {
  private pending = new Set<Promise<unknown>>();
  private runningAll = false;

  constructor(
    private sql: Sql,
    private reader: StripeReader,
    private secret: Buffer,
    private allowTest = false,
  ) {}

  async connection(projectId: string): Promise<StripeConnection | null> {
    const [row] = await this.sql<
      { keyLast4: string; connectedAt: Date; lastSyncedAt: Date | null; syncError: string | null }[]
    >`
      select key_last4 as "keyLast4", connected_at as "connectedAt",
             last_synced_at as "lastSyncedAt", sync_error as "syncError"
      from stripe_connections where project_id = ${projectId}`;
    if (!row) return null;
    return {
      keyLast4: row.keyLast4,
      connectedAt: row.connectedAt,
      lastSyncedAt: row.lastSyncedAt,
      keyRejected: row.syncError !== null,
    };
  }

  /** Refuses anything that is not a restricted key in the accepted mode, before it is used. */
  private checkShape(input: string): string {
    const key = input.trim();
    if (/^sk_/.test(key)) {
      throw new StripeConnectError(
        "That is a full secret key, which can do anything in your Stripe account. It was not used or saved. Delete it in Stripe now, since it has been typed into a web page, then create a restricted read-only key with the link below.",
      );
    }
    if (key.startsWith("rk_test_") && !this.allowTest) {
      throw new StripeConnectError(
        "That is a test-mode key. Switch Stripe out of test mode and create the key there.",
      );
    }
    const prefix = key.startsWith("rk_live_") || (this.allowTest && key.startsWith("rk_test_"));
    if (!prefix || key.length > 255 || !/^[A-Za-z0-9_]+$/.test(key)) {
      throw new StripeConnectError(
        "That does not look like a restricted Stripe key. It should start with rk_live_.",
      );
    }
    return key;
  }

  /**
   * Connects a project with the owner's key, or replaces the key of a connected project.
   * The key is used to read from Stripe before anything is stored.
   */
  async connect(project: OwnedProject, userId: string, input: string): Promise<void> {
    const key = this.checkShape(input);
    let recent: StripeCharge[];
    let accountId: string | null;
    let canWrite: boolean;
    try {
      canWrite = await this.reader.canCreateCharges(key);
      recent = await this.reader.listCharges(key);
      await this.reader.listDisputes(key, new Date(Date.now() - SYNC_DAYS.connect * DAY_MS));
      accountId = await this.reader.accountId(key);
    } catch (err) {
      if (!(err instanceof StripeError)) throw err;
      throw new StripeConnectError(
        err.kind === "key_rejected"
          ? "Stripe did not accept that key. Check that you copied all of it and that it has not been deleted."
          : err.kind === "not_permitted"
            ? "That key is not allowed to read payments and disputes. Create it with the link below and leave the permissions as they are."
            : "Stripe could not be reached, so nothing was saved. Try again in a minute.",
      );
    }

    if (canWrite) {
      throw new StripeConnectError(
        "That key can do more than read: it is allowed to create charges. It was not saved. Delete it in Stripe and create a read-only one with the link below, leaving the permissions as they are.",
      );
    }

    const { sql } = this;
    const stored = {
      key_ciphertext: encryptKey(this.secret, project.id, key),
      key_last4: key.slice(-4),
    };
    const [existing] = await sql<{ accountId: string | null }[]>`
      select stripe_account_id as "accountId" from stripe_connections
      where project_id = ${project.id}`;

    if (existing) {
      if (!(await this.sameAccount(project.id, existing.accountId, accountId, key))) {
        throw new StripeConnectError(
          "That key belongs to a different Stripe account. To switch accounts, disconnect first.",
        );
      }
      try {
        await sql`
          update stripe_connections
          set ${sql(stored)}, sync_error = null,
              stripe_account_id = coalesce(stripe_account_id, ${accountId})
          where project_id = ${project.id}`;
      } catch (err) {
        if (isUniqueViolation(err)) throw new StripeConnectError(TAKEN);
        throw err;
      }
      this.start(project.id, SYNC_DAYS.manual);
      return;
    }

    const ids = recent.map((c) => c.id).filter((id) => typeof id === "string");
    if (ids.length) {
      const [taken] = await sql`
        select 1 from stripe_payments
        where charge_id in ${sql(ids)} and project_id <> ${project.id} limit 1`;
      if (taken) throw new StripeConnectError(TAKEN);
    }
    try {
      await sql`insert into stripe_connections ${sql({
        project_id: project.id,
        ...stored,
        stripe_account_id: accountId,
        connected_by: userId,
      })}`;
    } catch (err) {
      if (isUniqueViolation(err)) throw new StripeConnectError(TAKEN);
      throw err;
    }
    this.start(project.id, SYNC_DAYS.connect);
  }

  /** Whether a replacement key reads the account the project is already connected to. */
  private async sameAccount(
    projectId: string,
    storedAccount: string | null,
    newAccount: string | null,
    key: string,
  ): Promise<boolean> {
    if (storedAccount && newAccount) return storedAccount === newAccount;
    const [sample] = await this.sql<{ chargeId: string }[]>`
      select charge_id as "chargeId" from stripe_payments
      where project_id = ${projectId} order by created_at desc limit 1`;
    // With no account ID and no payment yet there is nothing to compare, and nothing to mix up.
    if (!sample) return true;
    try {
      return await this.reader.hasCharge(key, sample.chargeId);
    } catch (err) {
      if (!(err instanceof StripeError)) throw err;
      throw new StripeConnectError(
        "Stripe could not be reached, so nothing was saved. Try again in a minute.",
      );
    }
  }

  /** Deletes the stored key and every payment read with it. The key itself lives on at Stripe. */
  async disconnect(project: OwnedProject): Promise<void> {
    await this.sql`delete from stripe_connections where project_id = ${project.id}`;
  }

  /** Reads one project's payments of the last `days` days from Stripe and stores them. */
  async sync(projectId: string, days: number): Promise<SyncOutcome> {
    const { sql } = this;
    const [conn] = await sql<
      { ciphertext: string; lastSyncedAt: Date | null; syncError: string | null }[]
    >`
      select key_ciphertext as ciphertext, last_synced_at as "lastSyncedAt",
             sync_error as "syncError"
      from stripe_connections where project_id = ${projectId}`;
    if (!conn || conn.syncError) return "skipped";

    const reject = async () => {
      await sql`update stripe_connections set sync_error = ${KEY_REJECTED}
                where project_id = ${projectId} and key_ciphertext = ${conn.ciphertext}`;
      return "rejected" as const;
    };

    let charges: StripeCharge[];
    let disputes: StripeDispute[];
    let key: string;
    try {
      key = decryptKey(this.secret, projectId, conn.ciphertext);
    } catch {
      // A key that cannot be decrypted (the encryption setting changed) is as good as rejected.
      return reject();
    }
    try {
      const since = new Date(Date.now() - days * DAY_MS);
      charges = await this.reader.listCharges(key, since);
      disputes = await this.reader.listDisputes(key, since);
    } catch (err) {
      if (!(err instanceof StripeError)) throw err;
      return err.kind === "temporary" ? "failed" : reject();
    }

    const payments = charges
      .map((c) => mapCharge(c, this.allowTest))
      .filter((p): p is StoredPayment => p !== null);
    const disputed = mapDisputes(disputes);

    return sql.begin(async (tx): Promise<SyncOutcome> => {
      // Stop if the key was replaced or the project disconnected while Stripe was being read.
      const [still] = await tx`
        select 1 from stripe_connections
        where project_id = ${projectId} and key_ciphertext = ${conn.ciphertext} for update`;
      if (!still) return "skipped";

      const ids = payments.map((p) => p.chargeId);
      const foreign = ids.length
        ? await tx<{ chargeId: string }[]>`
            select charge_id as "chargeId" from stripe_payments
            where charge_id in ${tx(ids)} and project_id <> ${projectId}`
        : [];
      if (foreign.length && !conn.lastSyncedAt) {
        // This account's payments already count for another project.
        await tx`delete from stripe_connections where project_id = ${projectId}`;
        return "taken";
      }
      const skip = new Set(foreign.map((f) => f.chargeId));
      const rows = payments
        .filter((p) => !skip.has(p.chargeId))
        .map((p) => ({
          charge_id: p.chargeId,
          created_at: p.createdAt.toISOString(),
          currency: p.currency,
          amount: p.amount,
          amount_refunded: p.amountRefunded,
        }));
      for (let i = 0; i < rows.length; i += 1000) {
        await tx`
          insert into stripe_payments
            (charge_id, project_id, created_at, currency, amount, amount_refunded, usd_rate)
          select r.charge_id, ${projectId}, r.created_at, r.currency, r.amount, r.amount_refunded,
                 ${rateFor(tx, tx`r.currency`, tx`r.created_at`)}
          from jsonb_to_recordset(${tx.json(rows.slice(i, i + 1000))}) as r(
            charge_id text, created_at timestamptz, currency text,
            amount bigint, amount_refunded bigint)
          on conflict (charge_id) do update set
            amount = excluded.amount,
            -- A refund is never undone, so an older reading cannot lower it.
            amount_refunded = greatest(stripe_payments.amount_refunded, excluded.amount_refunded),
            -- The rate is fixed the first time one is known.
            usd_rate = coalesce(stripe_payments.usd_rate, excluded.usd_rate)`;
      }
      for (const [chargeId, amount] of disputed) {
        await tx`update stripe_payments set amount_disputed = least(${amount}, amount)
                 where charge_id = ${chargeId} and project_id = ${projectId}`;
      }
      await tx`update stripe_connections set last_synced_at = now(), sync_error = null
               where project_id = ${projectId}`;
      return "synced";
    });
  }

  /** Runs a sync without making the request that asked for it wait. Failures are logged. */
  start(projectId: string, days: number): void {
    const run = this.sync(projectId, days)
      .catch((err) => console.error(`Stripe sync failed for project ${projectId}:`, describe(err)))
      .finally(() => this.pending.delete(run));
    this.pending.add(run);
  }

  /** Resolves when every background sync started so far has finished. */
  async idle(): Promise<void> {
    while (this.pending.size) await Promise.all(this.pending);
  }

  /**
   * Syncs every connection that has a working key, one after another, least recently
   * synced first. One connection failing does not stop the rest.
   */
  async syncAll(days: number): Promise<Record<SyncOutcome, number>> {
    const counts: Record<SyncOutcome, number> = {
      synced: 0,
      rejected: 0,
      failed: 0,
      skipped: 0,
      taken: 0,
    };
    if (this.runningAll) return counts;
    this.runningAll = true;
    try {
      const rows = await this.sql<{ projectId: string }[]>`
        select project_id as "projectId" from stripe_connections
        where sync_error is null order by last_synced_at nulls first`;
      for (const { projectId } of rows) {
        try {
          counts[await this.sync(projectId, days)]++;
        } catch (err) {
          counts.failed++;
          console.error(`Stripe sync failed for project ${projectId}:`, describe(err));
        }
      }
    } finally {
      this.runningAll = false;
    }
    return counts;
  }
}

/** An error reduced to its message, so nothing attached to it (a query, its values) is logged. */
const describe = (err: unknown) => (err instanceof Error ? err.message : "unknown error");

/** Removes verified payments older than the retention period, with the same cutoff as events. */
export async function deleteExpiredPayments(
  sql: Sql,
  retentionMonths: number,
  now = new Date(),
): Promise<number> {
  const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - retentionMonths, 1));
  const rows = await sql`delete from stripe_payments where created_at < ${cutoff} returning 1`;
  return rows.length;
}
