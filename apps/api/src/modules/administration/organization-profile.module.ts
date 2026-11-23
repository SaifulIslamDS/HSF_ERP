import { randomUUID } from "node:crypto";
import {
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Injectable,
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
}

interface SyntheticProfileOptions {
  readonly trust: TrustedJwks;
  readonly scope: ProfileScope;
  readonly source: ProfileAccessSource;
  readonly audit: { record(event: ProfileAuditEvent): Promise<void> };
}

const optionsToken = Symbol("synthetic organization profile options");
const cacheControl = "private, no-store, max-age=0";

@Injectable()
class OrganizationProfileGuard implements CanActivate {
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
    let account: ProfileAccount | null = null;
    const record = (decision: ProfileAuditEvent["decision"], reason: ProfileAuditEvent["reason"]) =>
      this.options.audit.record({
        ...event,
        id: randomUUID(),
        decision,
        reason,
        ...(account ? { actorId: account.id, organizationId: account.organizationId } : {}),
      });

    const deny = async (reason: ProfileAuditEvent["reason"]) => {
      try {
        await record("deny", reason);
      } catch {
        // An unavailable sink must not change a denial into access or expose sink details.
      }
    };

    const identity = this.verifier.verifyBearer(request.headers.authorization);
    if (!identity) {
      await deny("invalid_identity");
      throw new UnauthorizedException();
    }

    let allowed: boolean;
    try {
      account = await this.options.source.findAccount(identity);
      allowed =
        account !== null &&
        (await canReadProfile(this.options.source, account, this.options.scope, Date.now()));
    } catch {
      await deny("access_unavailable");
      throw new ServiceUnavailableException();
    }
    if (!allowed) {
      await deny("access_denied");
      throw new ForbiddenException();
    }

    try {
      await record("allow", "authorized");
    } catch {
      throw new ServiceUnavailableException();
    }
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
