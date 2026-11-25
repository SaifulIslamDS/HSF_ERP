import { randomUUID } from "node:crypto";
import {
  sessionProofHeader,
  type createSessionTrust,
  type ErpSessionBinding,
  type ErpSessionRegistry,
} from "@hsf/auth/session-trust";
import {
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  MethodNotAllowedException,
  Module,
  NotFoundException,
  Param,
  Post,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
  type CanActivate,
  type DynamicModule,
  type ExecutionContext,
} from "@nestjs/common";
import { JwksVerifier, type TrustedJwks, type VerifiedIdentity } from "../auth/jwks-verifier.js";
import {
  canReadProfile,
  organizationProfilePermission,
  type ProfileAccessSource,
  type ProfileAccount,
  type ProfileScope,
} from "./organization-profile.policy.js";

export interface ProfileAuditEvent {
  readonly id: string;
  readonly timestamp: string;
  readonly action: typeof organizationProfilePermission;
  readonly decision: "allow" | "deny";
  readonly reason: "authorized" | "invalid_identity" | "access_denied" | "access_unavailable";
  readonly correlationId: string;
  readonly actorId?: string;
  readonly organizationId?: string;
  readonly unitId?: string;
  readonly locationId?: string;
}

export interface ProfileDecisionStore {
  inSnapshot<T>(
    work: (
      source: ProfileAccessSource & {
        record(event: ProfileAuditEvent): Promise<void>;
        sessions?: ErpSessionRegistry;
      },
    ) => Promise<T>,
  ): Promise<T>;
}

export interface ProfileIdentityVerifier {
  verifyBearer(
    authorization: string | undefined,
  ): VerifiedIdentity | null | Promise<VerifiedIdentity | null>;
}

type SyntheticProfileOptions = {
  readonly scope: ProfileScope;
  readonly store: ProfileDecisionStore;
  readonly functionalSession?: {
    readonly trust: ReturnType<typeof createSessionTrust>;
    readonly verifyForLogout: ProfileIdentityVerifier["verifyBearer"];
  };
} & ({ readonly trust: TrustedJwks } | { readonly verifier: ProfileIdentityVerifier });

const optionsToken = Symbol("synthetic organization profile options");
const verifierToken = Symbol("synthetic organization profile verifier");
const cacheControl = "private, no-store, max-age=0";

function mfaBinding(identity: VerifiedIdentity | null): ErpSessionBinding | null {
  return identity?.assurance === "aal2" && identity.providerSessionId
    ? {
        issuer: identity.issuer,
        subject: identity.subject,
        providerSessionId: identity.providerSessionId,
      }
    : null;
}

function requiredRegistry(registry: ErpSessionRegistry | undefined): ErpSessionRegistry {
  if (!registry) throw new Error("Functional ERP session registry unavailable");
  return registry;
}

@Injectable()
class OrganizationProfileGuard implements CanActivate {
  private readonly logger = new Logger(OrganizationProfileGuard.name);

  constructor(
    @Inject(verifierToken) private readonly verifier: ProfileIdentityVerifier,
    @Inject(optionsToken) private readonly options: SyntheticProfileOptions,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<{ method: string; headers: { authorization?: string } }>();
    const response = http.getResponse<{ setHeader(name: string, value: string): void }>();
    const correlationId = randomUUID();
    response.setHeader("Cache-Control", cacheControl);
    response.setHeader("X-Correlation-Id", correlationId);
    if (request.method !== "GET") throw new MethodNotAllowedException();

    const event: Pick<ProfileAuditEvent, "timestamp" | "action" | "correlationId"> = {
      timestamp: new Date().toISOString(),
      action: organizationProfilePermission,
      correlationId,
    };
    const auditEvent = (
      decision: ProfileAuditEvent["decision"],
      reason: ProfileAuditEvent["reason"],
      account: ProfileAccount | null,
    ): ProfileAuditEvent => ({
      ...event,
      id: randomUUID(),
      decision,
      reason,
      ...(account ? { actorId: account.id, organizationId: account.organizationId } : {}),
      ...(decision === "allow"
        ? { unitId: this.options.scope.unitId, locationId: this.options.scope.locationId }
        : {}),
    });

    const deny = async (reason: ProfileAuditEvent["reason"]) => {
      try {
        await this.options.store.inSnapshot((source) =>
          source.record(auditEvent("deny", reason, null)),
        );
      } catch {
        this.logger.warn("COM profile denial audit unavailable");
      }
    };

    let identity: VerifiedIdentity | null;
    try {
      identity = await this.verifier.verifyBearer(request.headers.authorization);
    } catch {
      this.logger.warn("COM profile identity verification unavailable");
      await deny("access_unavailable");
      throw new ServiceUnavailableException();
    }
    if (!identity) {
      await deny("invalid_identity");
      throw new UnauthorizedException();
    }
    const binding = mfaBinding(identity);
    if (this.options.functionalSession && !binding) {
      await deny("invalid_identity");
      throw new UnauthorizedException();
    }

    let denied = false;
    let auditAttempted = false;
    let allowed: boolean;
    try {
      allowed = await this.options.store.inSnapshot(async (source) => {
        const account = await source.findAccount(identity);
        const allowed =
          account !== null &&
          (await canReadProfile(source, account, this.options.scope, Date.now())) &&
          (!this.options.functionalSession ||
            (binding !== null &&
              (await requiredRegistry(source.sessions).isActive(binding, account.organizationId))));
        denied = !allowed;
        auditAttempted = true;
        await source.record(
          auditEvent(allowed ? "allow" : "deny", allowed ? "authorized" : "access_denied", account),
        );
        return allowed;
      });
    } catch {
      this.logger.warn("COM profile authorization or audit unavailable");
      if (denied) throw new ForbiddenException();
      if (!auditAttempted) await deny("access_unavailable");
      throw new ServiceUnavailableException();
    }
    if (!allowed) throw new ForbiddenException();
    return true;
  }
}

@Controller("administration/organization-profile/session")
class OrganizationProfileSessionController {
  constructor(
    @Inject(optionsToken) private readonly options: SyntheticProfileOptions,
    @Inject(verifierToken) private readonly verifier: ProfileIdentityVerifier,
  ) {}

  @Post(":action")
  @HttpCode(204)
  async changeSession(
    @Param("action") action: string,
    @Headers("authorization") bearer: string | undefined,
    @Headers(sessionProofHeader) header: unknown,
    @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void },
  ): Promise<void> {
    response.setHeader("Cache-Control", cacheControl);
    const functional = this.options.functionalSession;
    if (!functional || (action !== "issue" && action !== "activity" && action !== "logout")) {
      throw new NotFoundException();
    }
    if (!bearer || bearer.length > 16_384) throw new UnauthorizedException();
    const proof = await functional.trust.verify(action, bearer, header);
    if (!proof) throw new ForbiddenException();

    let binding: ErpSessionBinding | null;
    try {
      binding = mfaBinding(
        await (action === "logout"
          ? functional.verifyForLogout(bearer)
          : this.verifier.verifyBearer(bearer)),
      );
    } catch {
      throw new ServiceUnavailableException();
    }
    if (!binding) throw new UnauthorizedException();
    const verified = binding;
    let changed: boolean;
    try {
      changed = await this.options.store.inSnapshot(async (source) => {
        const sessions = requiredRegistry(source.sessions);
        if (action === "logout") return sessions.revoke(verified);
        const account = await source.findAccount(verified);
        const scope = this.options.scope;
        if (!account || !(await canReadProfile(source, account, scope, Date.now()))) return false;
        const written =
          action === "issue"
            ? await sessions.issue(verified, account.organizationId, proof.id, proof.signedAt)
            : await sessions.recordActivity(verified, account.organizationId, proof.signedAt);
        if (!written) return false;
        // Recheck grant validity after any registry lock wait. Throw to roll back the write.
        if (!(await canReadProfile(source, account, scope, Date.now()))) {
          throw new ForbiddenException();
        }
        await source.record({
          id: randomUUID(),
          timestamp: new Date().toISOString(),
          action: organizationProfilePermission,
          decision: "allow",
          reason: "authorized",
          correlationId: randomUUID(),
          actorId: account.id,
          organizationId: account.organizationId,
          unitId: scope.unitId,
          locationId: scope.locationId,
        });
        return true;
      });
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      throw new ServiceUnavailableException();
    }
    if (!changed) throw new ForbiddenException();
  }
}

@Controller("administration/organization-profile")
@UseGuards(OrganizationProfileGuard)
class OrganizationProfileController {
  @Get()
  read() {
    return {
      name: "Synthetic COM Organization",
      unit: "Synthetic COM",
      location: "Synthetic Head Office",
      synthetic: true,
    };
  }
}

@Module({})
export class SyntheticOrganizationProfileModule {
  static register(options: SyntheticProfileOptions): DynamicModule {
    if (process.env.NODE_ENV !== "test") {
      throw new Error("Synthetic organization profile requires the test environment");
    }

    return {
      module: SyntheticOrganizationProfileModule,
      controllers: [
        OrganizationProfileController,
        ...(options.functionalSession ? [OrganizationProfileSessionController] : []),
      ],
      providers: [
        { provide: optionsToken, useValue: options },
        {
          provide: verifierToken,
          useValue: "trust" in options ? new JwksVerifier(options.trust) : options.verifier,
        },
        OrganizationProfileGuard,
      ],
    };
  }
}
