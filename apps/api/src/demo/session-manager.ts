import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";

/**
 * Local synthetic session minting for the loopback demonstration.
 *
 * This is the same accepted R5 flow used by the disposable finance acceptance
 * harness: a callback flow, an MFA flow, a committed candidate audit row, then a
 * durable ERP session with an independent browser completion credential. The
 * demo composition does not bypass any of those controls; it only supplies the
 * synthetic provider identity and re-mints before the 30-minute inactivity
 * window closes so a management walkthrough can stay open.
 */

export interface DemoDatabaseConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly apiUser: string;
  readonly apiPassword: string;
  readonly webUser: string;
  readonly webPassword: string;
}

export interface DemoSessionConfig {
  readonly environment: string;
  readonly issuer: string;
  readonly organizationId: string;
  readonly auditUnitId: string;
  readonly auditLocationId: string;
  readonly database: DemoDatabaseConfig;
}

export interface DemoActorSeed {
  readonly userId: string;
  readonly subject: string;
}

export interface DemoSessionMaterial {
  readonly providerSessionId: string;
  readonly browserDigest: string;
  readonly completionDigest: string;
  readonly mintedAt: number;
}

const callback = "https://synthetic-demo.invalid/auth/com/callback";
const refreshAfterMs = 10 * 60 * 1000;

export class DemoSessionManager {
  private readonly sessions = new Map<string, DemoSessionMaterial>();

  constructor(private readonly config: DemoSessionConfig) {}

  current(subject: string): DemoSessionMaterial | null {
    return this.sessions.get(subject) ?? null;
  }

  async ensure(actor: DemoActorSeed): Promise<DemoSessionMaterial> {
    const existing = this.sessions.get(actor.subject);
    if (existing && Date.now() - existing.mintedAt < refreshAfterMs) return existing;
    const minted = await this.mint(actor);
    this.sessions.set(actor.subject, minted);
    return minted;
  }

  private async mint(actor: DemoActorSeed): Promise<DemoSessionMaterial> {
    const { database, environment, issuer, organizationId } = this.config;
    const { auditUnitId, auditLocationId } = this.config;
    const web = new Client({
      host: database.host,
      port: database.port,
      database: database.database,
      user: database.webUser,
      password: database.webPassword,
      ssl: false,
    });
    const api = new Client({
      host: database.host,
      port: database.port,
      database: database.database,
      user: database.apiUser,
      password: database.apiPassword,
      ssl: false,
    });
    await web.connect();
    await api.connect();
    const flowId = randomUUID();
    const context = randomBytes(32).toString("hex");
    const browser = randomBytes(32).toString("hex");
    const completion = createHash("sha256").update(randomBytes(32)).digest("hex");
    const expires = new Date(Date.now() + 120_000).toISOString();
    const provider = randomUUID();
    try {
      const created = await web.query<{ ok: boolean }>(
        "SELECT hsf_create_com_flow($1,$2,'callback',$3,$4,$5,$6::timestamptz,NULL,NULL,NULL) AS ok",
        [environment, flowId, callback, context, browser, expires],
      );
      if (created.rows[0]?.ok !== true) throw new Error("Demo callback flow was not created");
      await web.query("SELECT hsf_consume_com_flow($1,$2,'callback',$3,$4,$5)", [
        environment,
        flowId,
        callback,
        context,
        browser,
      ]);
      const mfa = await web.query<{ ok: boolean }>(
        "SELECT hsf_create_com_flow($1,$2,'mfa',$3,$4,$5,$6::timestamptz,$7,$8::uuid,$9::uuid) AS ok",
        [environment, flowId, callback, context, browser, expires, issuer, actor.subject, provider],
      );
      if (mfa.rows[0]?.ok !== true) throw new Error("Demo MFA flow was not created");
      const consumed = await web.query<{ expiresMs: string }>(
        "SELECT * FROM hsf_consume_com_flow($1,$2,'mfa',$3,$4,$5)",
        [environment, flowId, callback, context, browser],
      );
      const deadlineMs = Number(consumed.rows[0]?.expiresMs);
      if (!Number.isSafeInteger(deadlineMs)) throw new Error("Demo flow deadline missing");

      await api.query("BEGIN");
      try {
        await api.query(
          `INSERT INTO com_profile_audits
            (id,"timestamp",action,decision,reason,correlation_id,actor_id,organization_id,unit_id,location_id,event_kind)
           VALUES (gen_random_uuid(),clock_timestamp(),'administration.organization.view','ALLOW','AUTHORIZED',$1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,'CANDIDATE_ISSUED')`,
          [flowId, actor.userId, organizationId, auditUnitId, auditLocationId],
        );
        const issued = await api.query<{ ok: boolean }>(
          "SELECT hsf_issue_com_erp_session($1,$2::uuid,$3,$4,$5::uuid,$6::uuid,$7::uuid,$8::bigint,$9::bigint,$10,$11) AS ok",
          [
            environment,
            randomUUID(),
            issuer,
            actor.subject,
            provider,
            organizationId,
            flowId,
            Date.now(),
            deadlineMs,
            browser,
            completion,
          ],
        );
        if (issued.rows[0]?.ok !== true) throw new Error("Demo ERP session was not issued");
        await api.query("COMMIT");
      } catch (error) {
        await api.query("ROLLBACK");
        throw error;
      }
      return {
        providerSessionId: provider,
        browserDigest: browser,
        completionDigest: completion,
        mintedAt: Date.now(),
      };
    } finally {
      await web.end();
      await api.end();
    }
  }
}
