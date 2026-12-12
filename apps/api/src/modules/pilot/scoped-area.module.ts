import { randomUUID } from "node:crypto";
import { createEs256Verifier } from "@hsf/auth/es256";
import { sessionProofHeader, type createSessionTrust } from "@hsf/auth/session-trust";
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Module,
  MethodNotAllowedException,
  NotFoundException,
  Param,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
  type CanActivate,
  type DynamicModule,
  type ExecutionContext,
} from "@nestjs/common";
import {
  isScopedAction,
  isUuid,
  scopedActionPermissions,
  type ScopedAction,
} from "./scoped-area.policy.js";

/**
 * Synthetic, local-only scoped-area and grant-administration API for P1-R.
 *
 * Deliberately separate from the reviewed COM profile module. No COM table,
 * permission, release row or audit table is read or written. The client never
 * supplies a scope: an area read selects a release by route segment, and grant
 * administration resolves its scope from the caller's own single live grant.
 *
 * Every protected decision and every grant mutation is audited inside the same
 * database transaction by a `SECURITY DEFINER` function. The runtime role has no
 * table privilege at all, so a stale or borrowed runtime credential cannot read
 * or write a scoped record directly.
 */

const cacheControl = "private, no-store, max-age=0";

export interface ScopedAreaBinding {
  readonly environment: string;
  readonly issuer: string;
  readonly subject: string;
  readonly providerSessionId: string;
  readonly browserDigest: string;
  readonly completionDigest: string;
  readonly signedAt: number;
}

export interface ScopedAreaRow {
  readonly allowed: boolean;
  readonly reason: string;
  readonly unitCode: string | null;
  readonly locationCode: string | null;
  readonly locationName: string | null;
  readonly locationType: string | null;
  readonly projectCode: string | null;
  readonly projectName: string | null;
}

export interface ScopedGrantRow {
  readonly grantId: string;
  readonly targetUserId: string;
  readonly targetEmail: string;
  readonly roleCode: string;
  readonly permissionCode: string;
  readonly projectId: string | null;
  readonly unitId: string;
  readonly unitCode: string;
  readonly locationId: string;
  readonly locationCode: string;
  readonly status: string;
  readonly effectiveStatus: string;
  readonly requestedByEmail: string;
  readonly approvedByEmail: string | null;
  readonly validFrom: Date;
  readonly validTo: Date | null;
  readonly revokedAt: Date | null;
}

export interface ScopedGrantRequest {
  readonly targetUserId: string;
  readonly roleId: string;
  readonly permissionId: string;
  readonly projectId: string | null;
  readonly unitId: string;
  readonly locationId: string;
  readonly validUntil: Date;
}

export interface ScopedAccessSnapshot {
  readArea(
    identity: ScopedAreaBinding,
    route: string,
    action: string,
    correlationId: string,
  ): Promise<ScopedAreaRow | null>;
  recordDenial(
    identity: Pick<ScopedAreaBinding, "environment" | "issuer" | "subject">,
    action: string,
    reason: "INVALID_IDENTITY" | "ACCESS_DENIED" | "ACCESS_UNAVAILABLE",
    correlationId: string,
  ): Promise<boolean>;
  listGrants(identity: ScopedAreaBinding, correlationId: string): Promise<ScopedGrantRow[]>;
  createGrant(
    identity: ScopedAreaBinding,
    correlationId: string,
    request: ScopedGrantRequest,
  ): Promise<string | null>;
  approveGrant(
    identity: ScopedAreaBinding,
    correlationId: string,
    grantId: string,
  ): Promise<boolean>;
  revokeGrant(
    identity: ScopedAreaBinding,
    correlationId: string,
    grantId: string,
  ): Promise<boolean>;
  requirePermission(identity: ScopedAreaBinding, permission: string): Promise<boolean>;
}

export interface ScopedAccessStore {
  inBoundSnapshot<T>(
    environment: string,
    work: (snapshot: ScopedAccessSnapshot) => Promise<T>,
  ): Promise<T>;
}

export interface ScopedAreaDefinition {
  readonly key: string;
  readonly route: string;
  readonly action: ScopedAction;
}

export interface ScopedAreaApiOptions {
  readonly environment: string;
  readonly apiHost: string;
  readonly supabaseOrigin: string;
  readonly supabasePublishableKey: string;
  readonly trust: ReturnType<typeof createSessionTrust>;
  readonly areas: readonly ScopedAreaDefinition[];
  readonly store: ScopedAccessStore;
  readonly fetcher: typeof fetch;
}

interface VerifiedBearer {
  readonly issuer: string;
  readonly subject: string;
  readonly providerSessionId?: string;
  readonly assurance?: "aal1" | "aal2";
}

interface ScopedRequest {
  method: string;
  headers: Record<string, string | undefined>;
  params: Record<string, string>;
  body?: unknown;
  scopedAreaRecord?: ScopedAreaRow;
}

interface AuthorizedRequest extends ScopedRequest {
  readonly scopedBinding?: ScopedAreaBinding;
  readonly scopedCorrelationId?: string;
}

const optionsToken = Symbol("p1-r scoped area options");

type DenialReason = "INVALID_IDENTITY" | "ACCESS_DENIED" | "ACCESS_UNAVAILABLE";

/**
 * Verified bearer plus a fresh possession proof for the client, bound to one
 * environment. Returns a discriminated result so the caller can emit the right
 * status and audit reason without guessing.
 */
type AuthorizeResult =
  | { readonly ok: true; readonly binding: ScopedAreaBinding }
  | {
      readonly ok: false;
      readonly status: 401 | 403 | 503;
      readonly reason: DenialReason;
      /** Present once the bearer has been verified, so denials can be audited. */
      readonly issuer?: string;
      readonly subject?: string;
    };

@Injectable()
class ScopedAuthorizer {
  private readonly verify: (authorization: string | undefined) => Promise<VerifiedBearer | null>;

  constructor(@Inject(optionsToken) readonly options: ScopedAreaApiOptions) {
    this.verify = createEs256Verifier(
      new URL(options.supabaseOrigin).origin + "/auth/v1",
      options.supabasePublishableKey,
      options.fetcher,
    ) as (authorization: string | undefined) => Promise<VerifiedBearer | null>;
  }

  async authorize(
    request: ScopedRequest,
    signal: "read" | "activity" = "read",
  ): Promise<AuthorizeResult> {
    if (!request.headers.authorization)
      return { ok: false, status: 401, reason: "INVALID_IDENTITY" };
    if (request.headers.host !== this.options.apiHost) {
      return { ok: false, status: 403, reason: "ACCESS_DENIED" };
    }

    let identity: VerifiedBearer | null;
    try {
      identity = await this.verify(request.headers.authorization);
    } catch {
      return { ok: false, status: 503, reason: "ACCESS_UNAVAILABLE" };
    }
    if (!identity) return { ok: false, status: 401, reason: "INVALID_IDENTITY" };

    // The possession proof must bind to the operation class: a read proof does
    // not authenticate a grant mutation, and vice versa.
    const proof = await this.options.trust.verify(
      signal,
      request.headers.authorization,
      request.headers[sessionProofHeader],
    );
    if (!proof?.completion)
      return {
        ok: false,
        status: 403,
        reason: "ACCESS_DENIED",
        issuer: identity.issuer,
        subject: identity.subject,
      };
    if (!identity.providerSessionId || identity.assurance !== "aal2") {
      return {
        ok: false,
        status: 401,
        reason: "INVALID_IDENTITY",
        issuer: identity.issuer,
        subject: identity.subject,
      };
    }
    return {
      ok: true,
      binding: {
        environment: this.options.environment,
        issuer: identity.issuer,
        subject: identity.subject,
        providerSessionId: identity.providerSessionId,
        browserDigest: proof.completion.browserDigest,
        completionDigest: proof.completion.completionDigest,
        signedAt: proof.signedAt,
      },
    };
  }

  async deny(
    action: string,
    result: Extract<AuthorizeResult, { ok: false }>,
    correlationId: string,
  ): Promise<never> {
    try {
      await this.options.store.inBoundSnapshot(this.options.environment, (snapshot) =>
        snapshot.recordDenial(
          {
            environment: this.options.environment,
            issuer: result.issuer ?? "",
            subject: result.subject ?? "",
          },
          action,
          result.reason,
          correlationId,
        ),
      );
    } catch {
      // A denial is enforced regardless of whether its audit can commit.
    }
    if (result.status === 401) throw new UnauthorizedException();
    if (result.status === 503) throw new ServiceUnavailableException();
    throw new ForbiddenException();
  }
}

@Injectable()
class ScopedAreaGuard implements CanActivate {
  constructor(
    @Inject(optionsToken) private readonly options: ScopedAreaApiOptions,
    private readonly authorizer: ScopedAuthorizer,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<ScopedRequest>();
    const response = http.getResponse<{ setHeader(name: string, value: string): void }>();
    const correlationId = randomUUID();
    response.setHeader("Cache-Control", cacheControl);
    response.setHeader("X-Correlation-Id", correlationId);
    if (request.method !== "GET") throw new MethodNotAllowedException();

    // The route selects the release; an unknown segment is 404, never a scope.
    const area = this.options.areas.find((entry) => entry.key === request.params.area);
    if (!area) throw new NotFoundException();
    const requested = request.params.action;
    if (requested !== undefined && !isScopedAction(requested)) throw new NotFoundException();
    const action: ScopedAction = requested ?? area.action;
    const permission = scopedActionPermissions[action];

    const authorized = await this.authorizer.authorize(request);
    if (!authorized.ok) return this.authorizer.deny(permission, authorized, correlationId);

    let row: ScopedAreaRow | null;
    try {
      row = await this.options.store.inBoundSnapshot(this.options.environment, (snapshot) =>
        snapshot.readArea(authorized.binding, area.route, permission, correlationId),
      );
    } catch {
      throw new ServiceUnavailableException();
    }
    if (!row) throw new ServiceUnavailableException();
    if (!row.allowed) {
      if (row.reason === "INVALID_IDENTITY") throw new UnauthorizedException();
      throw new ForbiddenException();
    }
    request.scopedAreaRecord = row;
    return true;
  }
}

@Injectable()
class ScopedGrantGuard implements CanActivate {
  constructor(
    @Inject(optionsToken) private readonly options: ScopedAreaApiOptions,
    private readonly authorizer: ScopedAuthorizer,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<AuthorizedRequest>();
    const response = http.getResponse<{ setHeader(name: string, value: string): void }>();
    const correlationId = randomUUID();
    response.setHeader("Cache-Control", cacheControl);
    response.setHeader("X-Correlation-Id", correlationId);

    // The route selects the action; every grant route needs one live
    // `pilot.grant.admin` or `pilot.grant.approve` grant.
    const action = grantPermission(request);
    const authorized = await this.authorizer.authorize(
      request,
      request.method === "GET" ? "read" : "activity",
    );
    if (!authorized.ok) return this.authorizer.deny(action, authorized, correlationId);

    let permitted: boolean;
    try {
      permitted = await this.options.store.inBoundSnapshot(this.options.environment, (snapshot) =>
        snapshot.requirePermission(authorized.binding, action),
      );
    } catch {
      throw new ServiceUnavailableException();
    }
    if (!permitted) {
      return this.authorizer.deny(
        action,
        {
          ok: false,
          status: 403,
          reason: "ACCESS_DENIED",
          issuer: authorized.binding.issuer,
          subject: authorized.binding.subject,
        },
        correlationId,
      );
    }

    Object.assign(request, {
      scopedBinding: authorized.binding,
      scopedCorrelationId: correlationId,
    });
    return true;
  }
}

function grantPermission(request: ScopedRequest): string {
  const isGrant = request.params.grant !== undefined;
  const isDecision = request.params.decision === "approve";
  const method = request.method;
  if (!isGrant && method === "GET") return "pilot.grant.admin";
  if (!isGrant && method === "POST") return "pilot.grant.admin";
  if (isGrant && isDecision && method === "POST") return "pilot.grant.approve";
  if (isGrant && request.params.decision === "revoke" && method === "POST")
    return "pilot.grant.admin";
  throw new MethodNotAllowedException();
}

function authorizedRequest(request: AuthorizedRequest): {
  binding: ScopedAreaBinding;
  correlationId: string;
} {
  if (!request.scopedBinding || !request.scopedCorrelationId) throw new UnauthorizedException();
  return { binding: request.scopedBinding, correlationId: request.scopedCorrelationId };
}

function parseGrantRequest(value: unknown): ScopedGrantRequest {
  if (!value || typeof value !== "object") throw new BadRequestException("Invalid grant request");
  const body = value as Record<string, unknown>;
  for (const key of ["targetUserId", "roleId", "permissionId", "unitId", "locationId"] as const) {
    if (!isUuid(body[key])) throw new BadRequestException("Invalid " + key);
  }
  if (body.projectId !== undefined && body.projectId !== null && !isUuid(body.projectId)) {
    throw new BadRequestException("Invalid projectId");
  }
  if (typeof body.validUntil !== "string") throw new BadRequestException("Invalid validUntil");
  const validUntil = new Date(body.validUntil);
  if (!Number.isFinite(validUntil.getTime())) throw new BadRequestException("Invalid validUntil");
  return {
    targetUserId: body.targetUserId as string,
    roleId: body.roleId as string,
    permissionId: body.permissionId as string,
    projectId: typeof body.projectId === "string" ? body.projectId : null,
    unitId: body.unitId as string,
    locationId: body.locationId as string,
    validUntil,
  };
}

function parseGrantId(value: unknown): string {
  if (typeof value !== "string" || !isUuid(value)) throw new BadRequestException("Invalid grant");
  return value;
}

function presentArea(area: string, row: ScopedAreaRow, action: ScopedAction) {
  return {
    area,
    action,
    label: row.locationName,
    locationCode: row.locationCode,
    projectCode: row.projectCode,
    unitCode: row.unitCode,
    synthetic: true,
    record: {
      code: row.locationCode,
      name: row.locationName,
      type: row.locationType,
      project: row.projectCode ? { code: row.projectCode, name: row.projectName } : null,
    },
  };
}

function presentGrant(row: ScopedGrantRow) {
  return {
    grantId: row.grantId,
    targetUserId: row.targetUserId,
    targetEmail: row.targetEmail,
    roleCode: row.roleCode,
    permission: row.permissionCode,
    projectId: row.projectId,
    unitId: row.unitId,
    unitCode: row.unitCode,
    locationId: row.locationId,
    locationCode: row.locationCode,
    status: row.status,
    effectiveStatus: row.effectiveStatus,
    requestedByEmail: row.requestedByEmail,
    approvedByEmail: row.approvedByEmail,
    validFrom: row.validFrom.toISOString(),
    validTo: row.validTo?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

@Controller("pilot/scoped-area")
@UseGuards(ScopedAreaGuard)
class ScopedAreaController {
  @Get(":area")
  @HttpCode(200)
  read(@Param("area") area: string, @Req() request: ScopedRequest) {
    const row = request.scopedAreaRecord;
    if (!row) throw new ForbiddenException();
    return presentArea(area, row, "read");
  }

  @Get(":area/:action")
  @HttpCode(200)
  readAction(
    @Param("area") area: string,
    @Param("action") action: ScopedAction,
    @Req() request: ScopedRequest,
  ) {
    const row = request.scopedAreaRecord;
    if (!row) throw new ForbiddenException();
    return presentArea(area, row, action);
  }

  // Registered so the guard, not the router, rejects non-GET with 405.
  @Post(":area")
  @HttpCode(405)
  refuse() {
    throw new MethodNotAllowedException();
  }
}

@Controller("pilot/grants")
@UseGuards(ScopedGrantGuard)
class ScopedGrantController {
  constructor(@Inject(optionsToken) private readonly options: ScopedAreaApiOptions) {}

  @Get()
  @HttpCode(200)
  async list(@Req() request: AuthorizedRequest) {
    const { binding, correlationId } = authorizedRequest(request);
    const rows = await this.options.store.inBoundSnapshot(this.options.environment, (snapshot) =>
      snapshot.listGrants(binding, correlationId),
    );
    return { synthetic: true, grants: rows.map(presentGrant) };
  }

  @Post()
  @HttpCode(201)
  async create(@Req() request: AuthorizedRequest, @Body() body: unknown) {
    const { binding, correlationId } = authorizedRequest(request);
    const input = parseGrantRequest(body);
    const id = await this.options.store.inBoundSnapshot(this.options.environment, (snapshot) =>
      snapshot.createGrant(binding, correlationId, input),
    );
    if (!id) throw new ForbiddenException();
    return { synthetic: true, grantId: id, status: "PENDING" };
  }

  @Post(":grant/:decision")
  @HttpCode(200)
  async decide(
    @Req() request: AuthorizedRequest,
    @Param("grant") grant: string,
    @Param("decision") decision: string,
  ) {
    const { binding, correlationId } = authorizedRequest(request);
    const id = parseGrantId(grant);
    const ok = await this.options.store.inBoundSnapshot(this.options.environment, (snapshot) =>
      decision === "approve"
        ? snapshot.approveGrant(binding, correlationId, id)
        : snapshot.revokeGrant(binding, correlationId, id),
    );
    if (!ok) throw new ForbiddenException();
    return { synthetic: true, grantId: id, status: decision === "approve" ? "ACTIVE" : "REVOKED" };
  }
}

@Module({})
export class SyntheticScopedAreaModule {
  static register(options: ScopedAreaApiOptions): DynamicModule {
    if (process.env.NODE_ENV !== "test") {
      throw new Error("Synthetic scoped area requires the test environment");
    }
    return {
      module: SyntheticScopedAreaModule,
      controllers: [ScopedAreaController, ScopedGrantController],
      providers: [
        { provide: optionsToken, useValue: options },
        ScopedAuthorizer,
        ScopedAreaGuard,
        ScopedGrantGuard,
      ],
    };
  }
}
