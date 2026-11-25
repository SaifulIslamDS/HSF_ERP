import { randomUUID } from "node:crypto";
import {
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Injectable,
  Logger,
  MethodNotAllowedException,
  Module,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
  type CanActivate,
  type DynamicModule,
  type ExecutionContext,
} from "@nestjs/common";
import { JwksVerifier, type TrustedJwks } from "../auth/jwks-verifier.js";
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
      source: ProfileAccessSource & { record(event: ProfileAuditEvent): Promise<void> },
    ) => Promise<T>,
  ): Promise<T>;
}

interface SyntheticProfileOptions {
  readonly trust: TrustedJwks;
  readonly scope: ProfileScope;
  readonly store: ProfileDecisionStore;
}

const optionsToken = Symbol("synthetic organization profile options");
const cacheControl = "private, no-store, max-age=0";

@Injectable()
class OrganizationProfileGuard implements CanActivate {
  private readonly logger = new Logger(OrganizationProfileGuard.name);

  constructor(
    @Inject(JwksVerifier) private readonly verifier: JwksVerifier,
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

    const identity = this.verifier.verifyBearer(request.headers.authorization);
    if (!identity) {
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
          (await canReadProfile(source, account, this.options.scope, Date.now()));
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
      controllers: [OrganizationProfileController],
      providers: [
        { provide: optionsToken, useValue: options },
        { provide: JwksVerifier, useValue: new JwksVerifier(options.trust) },
        OrganizationProfileGuard,
      ],
    };
  }
}
