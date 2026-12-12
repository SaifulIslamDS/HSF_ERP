import { randomUUID } from "node:crypto";
import { createEs256Verifier } from "@hsf/auth/es256";
import { sessionProofHeader, type createSessionTrust } from "@hsf/auth/session-trust";
import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Module,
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

/**
 * Synthetic finance MVP API. Test-only and isolated from the ordinary AppModule.
 * All authorization, workflow, posting and audit happen inside caller-bound
 * database functions; this module only authenticates the caller and maps rows.
 */

const cacheControl = "private, no-store, max-age=0";

export interface FinScope {
  readonly organizationId: string;
  readonly projectId: string | null;
  readonly unitId: string;
  readonly locationId: string;
}

export interface FinIdentity {
  readonly environment: string;
  readonly issuer: string;
  readonly subject: string;
  readonly providerSessionId: string;
  readonly browserDigest: string;
  readonly completionDigest: string;
  readonly signedAt: number;
}

export interface FinRequisitionView {
  readonly id: string;
  readonly reference: string;
  readonly purpose: string;
  readonly amount: string;
  readonly status: string;
  readonly organizationId: string;
  readonly projectId: string | null;
  readonly unitId: string;
  readonly locationId: string;
}

export interface FinCashbookRow {
  readonly requisitionId: string;
  readonly reference: string;
  readonly cashOut: string;
  readonly cashIn: string;
  readonly expenseTotal: string;
  readonly advanceTotal: string;
  readonly outstanding: string;
}

export interface FinDashboard {
  readonly requisitionAmount: string;
  readonly advancePaid: string;
  readonly verifiedExpense: string;
  readonly outstandingAdvance: string;
  readonly netCashOutflow: string;
}

export interface FinRequisitionListRow {
  readonly id: string;
  readonly reference: string;
  readonly purpose: string;
  readonly amount: string;
  readonly status: string;
  readonly requestedById: string;
  readonly requestedByName: string;
  readonly advanceAmount: string;
  readonly expenseAmount: string;
  readonly outstanding: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface FinRequisitionDetail extends FinRequisitionListRow {
  readonly organizationId: string;
  readonly projectId: string | null;
  readonly unitId: string;
  readonly locationId: string;
  readonly submittedByName: string | null;
  readonly submittedAt: string | null;
  readonly reviewedByName: string | null;
  readonly reviewedAt: string | null;
  readonly approvedByName: string | null;
  readonly approvedAt: string | null;
  readonly advancePaidAt: string | null;
  readonly advancePaidByName: string | null;
  readonly evidenceRef: string | null;
  readonly expenseSubmittedAt: string | null;
  readonly expenseVerifiedByName: string | null;
  readonly expenseVerifiedAt: string | null;
  readonly voucherAmount: string;
  readonly voucherPostedAt: string | null;
  readonly voucherPostedByName: string | null;
}

export interface FinHistoryRow {
  readonly action: string;
  readonly decision: string;
  readonly reason: string;
  readonly actorName: string;
  readonly occurredAt: string;
}

export interface FinJournalRow {
  readonly entryId: string;
  readonly kind: string;
  readonly memo: string;
  readonly postedAt: string;
  readonly accountCode: string;
  readonly debit: string;
  readonly credit: string;
}

export interface FinCapabilities {
  readonly actorId: string | null;
  readonly canCreate: boolean;
  readonly canSubmit: boolean;
  readonly canReview: boolean;
  readonly canApprove: boolean;
  readonly canDisburse: boolean;
  readonly canExpense: boolean;
  readonly canVerify: boolean;
  readonly canPost: boolean;
  readonly canReverse: boolean;
  readonly canRead: boolean;
  readonly canCashbook: boolean;
  readonly canDashboard: boolean;
}

export interface FinCashbookMovement {
  readonly entryId: string;
  readonly postedAt: string;
  readonly reference: string;
  readonly description: string;
  readonly receipt: string;
  readonly payment: string;
  readonly balance: string;
}

export interface FinanceArea {
  readonly key: string;
  readonly scope: FinScope;
}

export interface FinanceEngine {
  create(
    i: FinIdentity,
    c: string,
    k: string,
    s: FinScope,
    reference: string,
    purpose: string,
    amount: string,
  ): Promise<string | null>;
  transition(
    i: FinIdentity,
    c: string,
    k: string,
    requisition: string,
    action: "submit" | "review" | "approve" | "pay" | "verify" | "post",
  ): Promise<boolean>;
  expense(
    i: FinIdentity,
    c: string,
    k: string,
    requisition: string,
    amount: string,
    evidence: string,
  ): Promise<boolean>;
  reverse(
    i: FinIdentity,
    c: string,
    k: string,
    requisition: string,
    reason: string,
  ): Promise<boolean>;
  get(i: FinIdentity, requisition: string): Promise<FinRequisitionView | null>;
  cashbook(i: FinIdentity, s: FinScope): Promise<FinCashbookRow[]>;
  dashboard(i: FinIdentity, s: FinScope): Promise<FinDashboard | null>;
  list(i: FinIdentity, s: FinScope): Promise<FinRequisitionListRow[]>;
  detail(i: FinIdentity, requisition: string): Promise<FinRequisitionDetail | null>;
  history(i: FinIdentity, requisition: string): Promise<FinHistoryRow[]>;
  journal(i: FinIdentity, requisition: string): Promise<FinJournalRow[]>;
  capabilities(i: FinIdentity, s: FinScope): Promise<FinCapabilities | null>;
  cashbookMovements(i: FinIdentity, s: FinScope): Promise<FinCashbookMovement[]>;
}

export interface FinanceApiOptions {
  readonly environment: string;
  readonly apiHost: string;
  readonly supabaseOrigin: string;
  readonly supabasePublishableKey: string;
  readonly trust: ReturnType<typeof createSessionTrust>;
  readonly areas: readonly FinanceArea[];
  readonly engine: FinanceEngine;
  readonly fetcher: typeof fetch;
}

interface VerifiedBearer {
  readonly issuer: string;
  readonly subject: string;
  readonly providerSessionId?: string;
  readonly assurance?: "aal1" | "aal2";
}

interface FinRequest {
  method: string;
  headers: Record<string, string | undefined>;
  params: Record<string, string>;
  body?: unknown;
  financeIdentity?: FinIdentity;
  financeScope?: FinScope;
  correlationId?: string;
}

const optionsToken = Symbol("finance mvp options");

function parseAmount(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new BadRequestException("Invalid amount");
  }
  const text = String(value);
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(text)) throw new BadRequestException("Invalid amount");
  return text;
}

function parseText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 512) {
    throw new BadRequestException("Invalid " + field);
  }
  return value;
}

function parseId(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f-]{36}$/.test(value)) {
    throw new BadRequestException("Invalid identifier");
  }
  return value;
}

function parseKey(body: Record<string, unknown>): string {
  const key = body.idempotencyKey;
  if (typeof key !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(key)) {
    throw new BadRequestException("Invalid idempotencyKey");
  }
  return key;
}

@Injectable()
class FinanceGuard implements CanActivate {
  private readonly verify: (a: string | undefined) => Promise<VerifiedBearer | null>;

  constructor(@Inject(optionsToken) private readonly options: FinanceApiOptions) {
    this.verify = createEs256Verifier(
      new URL(options.supabaseOrigin).origin + "/auth/v1",
      options.supabasePublishableKey,
      options.fetcher,
    ) as (a: string | undefined) => Promise<VerifiedBearer | null>;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<FinRequest>();
    const response = http.getResponse<{ setHeader(n: string, v: string): void }>();
    const correlationId = randomUUID();
    response.setHeader("Cache-Control", cacheControl);
    response.setHeader("X-Correlation-Id", correlationId);

    const area = this.options.areas.find((entry) => entry.key === request.params.area);
    if (!area) throw new NotFoundException();
    if (!request.headers.authorization) throw new UnauthorizedException();
    if (request.headers.host !== this.options.apiHost) throw new ForbiddenException();

    let identity: VerifiedBearer | null;
    try {
      identity = await this.verify(request.headers.authorization);
    } catch {
      throw new ServiceUnavailableException();
    }
    if (!identity) throw new UnauthorizedException();
    const signal = request.method === "GET" ? "read" : "activity";
    const proof = await this.options.trust.verify(
      signal,
      request.headers.authorization,
      request.headers[sessionProofHeader],
    );
    if (!proof?.completion) throw new ForbiddenException();
    if (!identity.providerSessionId || identity.assurance !== "aal2") {
      throw new UnauthorizedException();
    }
    request.financeIdentity = {
      environment: this.options.environment,
      issuer: identity.issuer,
      subject: identity.subject,
      providerSessionId: identity.providerSessionId,
      browserDigest: proof.completion.browserDigest,
      completionDigest: proof.completion.completionDigest,
      signedAt: proof.signedAt,
    };
    request.financeScope = area.scope;
    request.correlationId = correlationId;
    return true;
  }
}

function bound(request: FinRequest): {
  identity: FinIdentity;
  scope: FinScope;
  correlation: string;
} {
  if (!request.financeIdentity || !request.financeScope || !request.correlationId) {
    throw new UnauthorizedException();
  }
  return {
    identity: request.financeIdentity,
    scope: request.financeScope,
    correlation: request.correlationId,
  };
}

function bodyOf(request: FinRequest): Record<string, unknown> {
  if (!request.body || typeof request.body !== "object") {
    throw new BadRequestException("Invalid body");
  }
  return request.body as Record<string, unknown>;
}

@Controller("pilot/finance")
@UseGuards(FinanceGuard)
class FinanceController {
  constructor(@Inject(optionsToken) private readonly options: FinanceApiOptions) {}

  @Post(":area/requisitions")
  @HttpCode(201)
  async create(@Req() request: FinRequest) {
    const { identity, scope, correlation } = bound(request);
    const body = bodyOf(request);
    const id = await this.options.engine.create(
      identity,
      correlation,
      parseKey(body),
      scope,
      parseText(body.reference, "reference"),
      parseText(body.purpose, "purpose"),
      parseAmount(body.amount),
    );
    if (!id) throw new ForbiddenException();
    return { synthetic: true, requisitionId: id, status: "DRAFT" };
  }

  @Post(":area/requisitions/:id/:action")
  @HttpCode(200)
  async act(@Req() request: FinRequest, @Param("id") id: string, @Param("action") action: string) {
    const { identity, correlation } = bound(request);
    const body = bodyOf(request);
    const key = parseKey(body);
    const requisition = parseId(id);
    if (action === "expense") {
      const ok = await this.options.engine.expense(
        identity,
        correlation,
        key,
        requisition,
        parseAmount(body.amount),
        parseText(body.evidence, "evidence"),
      );
      if (!ok) throw new ForbiddenException();
      return { synthetic: true, requisitionId: requisition, status: "EXPENSE_SUBMITTED" };
    }
    if (action === "reverse") {
      const ok = await this.options.engine.reverse(
        identity,
        correlation,
        key,
        requisition,
        parseText(body.reason, "reason"),
      );
      if (!ok) throw new ForbiddenException();
      return { synthetic: true, requisitionId: requisition, status: "REVERSED" };
    }
    if (!["submit", "review", "approve", "pay", "verify", "post"].includes(action)) {
      throw new NotFoundException();
    }
    const ok = await this.options.engine.transition(
      identity,
      correlation,
      key,
      requisition,
      action as "submit" | "review" | "approve" | "pay" | "verify" | "post",
    );
    if (!ok) throw new ForbiddenException();
    return { synthetic: true, requisitionId: requisition, action };
  }

  @Get(":area/requisitions/:id")
  async get(@Req() request: FinRequest, @Param("id") id: string) {
    const { identity } = bound(request);
    const row = await this.options.engine.get(identity, parseId(id));
    if (!row) throw new ForbiddenException();
    return { synthetic: true, requisition: row };
  }

  @Get(":area/requisitions")
  async list(@Req() request: FinRequest) {
    const { identity, scope } = bound(request);
    return { synthetic: true, rows: await this.options.engine.list(identity, scope) };
  }

  @Get(":area/requisitions/:id/history")
  async history(@Req() request: FinRequest, @Param("id") id: string) {
    const { identity } = bound(request);
    return { synthetic: true, rows: await this.options.engine.history(identity, parseId(id)) };
  }

  @Get(":area/requisitions/:id/journal")
  async journal(@Req() request: FinRequest, @Param("id") id: string) {
    const { identity } = bound(request);
    return { synthetic: true, rows: await this.options.engine.journal(identity, parseId(id)) };
  }

  @Get(":area/detail/:id")
  async detail(@Req() request: FinRequest, @Param("id") id: string) {
    const { identity } = bound(request);
    const row = await this.options.engine.detail(identity, parseId(id));
    if (!row) throw new ForbiddenException();
    return { synthetic: true, detail: row };
  }

  @Get(":area/capabilities")
  async capabilities(@Req() request: FinRequest) {
    const { identity, scope } = bound(request);
    const capabilities = await this.options.engine.capabilities(identity, scope);
    if (!capabilities) throw new ForbiddenException();
    return { synthetic: true, capabilities };
  }

  @Get(":area/cashbook/movements")
  async cashbookMovements(@Req() request: FinRequest) {
    const { identity, scope } = bound(request);
    const capabilities = await this.options.engine.capabilities(identity, scope);
    if (!capabilities?.canCashbook) throw new ForbiddenException();
    return {
      synthetic: true,
      rows: await this.options.engine.cashbookMovements(identity, scope),
    };
  }

  @Get(":area/cashbook")
  async cashbook(@Req() request: FinRequest) {
    const { identity, scope } = bound(request);
    return { synthetic: true, rows: await this.options.engine.cashbook(identity, scope) };
  }

  @Get(":area/dashboard")
  async dashboard(@Req() request: FinRequest) {
    const { identity, scope } = bound(request);
    const totals = await this.options.engine.dashboard(identity, scope);
    if (!totals) throw new ForbiddenException();
    return { synthetic: true, totals };
  }
}

@Module({})
export class SyntheticFinanceModule {
  static register(options: FinanceApiOptions): DynamicModule {
    if (process.env.NODE_ENV !== "test") {
      throw new Error("Synthetic finance requires the test environment");
    }
    return {
      module: SyntheticFinanceModule,
      controllers: [FinanceController],
      providers: [{ provide: optionsToken, useValue: options }, FinanceGuard],
    };
  }
}
