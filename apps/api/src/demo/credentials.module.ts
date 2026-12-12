import { randomUUID, sign, type KeyObject } from "node:crypto";
import {
  Controller,
  Get,
  Headers,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  type DynamicModule,
} from "@nestjs/common";
import type { createSessionTrust } from "@hsf/auth/session-trust";
import type { DemoSessionManager } from "./session-manager.js";

/**
 * Loopback-only demonstration credential exchange.
 *
 * The Next.js server calls this endpoint; the browser never receives the
 * bearer or session proof. The endpoint only exists inside the explicitly
 * enabled synthetic composition and requires a per-start bridge secret. It does
 * not create an identity: the durable sessions were minted through the accepted
 * R5 flow, and the finance guard still verifies the bearer, proof, environment,
 * scope grant, release and audit on every protected call.
 */

export interface DemoCredentialActor {
  readonly key: string;
  readonly userId: string;
  readonly subject: string;
  readonly displayName: string;
  readonly summary: string;
}

export interface DemoCredentialsOptions {
  readonly bridgeSecret: string;
  readonly issuer: string;
  readonly keyId: string;
  readonly privateKey: KeyObject;
  readonly sessions: DemoSessionManager;
  readonly trust: ReturnType<typeof createSessionTrust>;
  readonly actors: readonly DemoCredentialActor[];
}

const optionsToken = Symbol("demo credential options");

interface CachedToken {
  readonly token: string;
  readonly providerSessionId: string;
  readonly expiresAt: number;
}

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

@Injectable()
class DemoCredentialsService {
  private readonly tokens = new Map<string, CachedToken>();

  constructor(@Inject(optionsToken) private readonly options: DemoCredentialsOptions) {}

  async material(actorKey: string) {
    const actor = this.options.actors.find((entry) => entry.key === actorKey);
    if (!actor) throw new NotFoundException();
    const session = await this.options.sessions.ensure({
      userId: actor.userId,
      subject: actor.subject,
    });
    let cached = this.tokens.get(actor.subject);
    if (
      !cached ||
      cached.providerSessionId !== session.providerSessionId ||
      cached.expiresAt - Date.now() < 60_000
    ) {
      cached = this.issue(actor, session.providerSessionId);
      this.tokens.set(actor.subject, cached);
    }
    const completion = {
      browserDigest: session.browserDigest,
      completionDigest: session.completionDigest,
    };
    const [readProof, activityProof] = await Promise.all([
      this.options.trust.sign("read", cached.token, randomUUID(), undefined, completion),
      this.options.trust.sign("activity", cached.token, randomUUID(), undefined, completion),
    ]);
    return {
      synthetic: true,
      actor: actor.key,
      displayName: actor.displayName,
      authorization: cached.token,
      readProof,
      activityProof,
      expiresAt: cached.expiresAt,
    };
  }

  private issue(actor: DemoCredentialActor, providerSessionId: string): CachedToken {
    const now = Math.floor(Date.now() / 1000);
    const head = base64url({ alg: "ES256", kid: this.options.keyId });
    const body = base64url({
      iss: this.options.issuer,
      aud: "authenticated",
      sub: actor.subject,
      role: "authenticated",
      is_anonymous: false,
      exp: now + 300,
      iat: now - 1,
      aal: "aal2",
      session_id: providerSessionId,
      amr: [{ method: "oauth", timestamp: now }],
    });
    const signature = sign("sha256", Buffer.from(head + "." + body), {
      key: this.options.privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    return {
      token: "Bearer " + head + "." + body + "." + signature,
      providerSessionId,
      expiresAt: (now + 300) * 1000,
    };
  }
}

@Controller("demo")
class DemoCredentialsController {
  constructor(
    @Inject(optionsToken) private readonly options: DemoCredentialsOptions,
    private readonly service: DemoCredentialsService,
  ) {}

  private verify(bridge: string | undefined) {
    if (bridge !== this.options.bridgeSecret) throw new NotFoundException();
  }

  @Get("health")
  health(@Headers("x-demo-bridge") bridge: string | undefined) {
    this.verify(bridge);
    return { synthetic: true, mode: "local-synthetic", status: "ok" };
  }

  @Get("credentials/:actor")
  credentials(@Headers("x-demo-bridge") bridge: string | undefined, @Param("actor") actor: string) {
    this.verify(bridge);
    return this.service.material(actor);
  }
}

@Module({})
export class DemoCredentialsModule {
  static register(options: DemoCredentialsOptions): DynamicModule {
    return {
      module: DemoCredentialsModule,
      controllers: [DemoCredentialsController],
      providers: [{ provide: optionsToken, useValue: options }, DemoCredentialsService],
    };
  }
}
