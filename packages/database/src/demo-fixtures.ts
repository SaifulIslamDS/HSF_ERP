/**
 * Local synthetic demonstration fixtures.
 *
 * These identifiers exist only inside the loopback demonstration composition.
 * They do not establish HSF roles, approval authority, thresholds, account codes
 * or any institutional fact. The shared finance engine still authorizes every
 * action from the signed identity, durable session, exact scope grant and
 * independent finance release.
 */

export const DEMO_ENVIRONMENT = "isolated-test";
export const DEMO_ISSUER = "https://synthetic-demo.invalid/auth/v1";
export const DEMO_ORGANIZATION_ID = "00000000-0000-4000-8000-000000000001";

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");

export const DEMO_AREA_IDS = {
  com: { unitId: id(2), locationId: id(5), projectId: null },
  e4bl: { unitId: id(3), locationId: id(6), projectId: id(8) },
  a2phc: { unitId: id(4), locationId: id(7), projectId: id(9) },
} as const;

export type DemoAreaKey = keyof typeof DEMO_AREA_IDS;

export const DEMO_AREAS: readonly {
  key: DemoAreaKey;
  label: string;
  description: string;
  projectId: string | null;
  unitId: string;
  locationId: string;
}[] = [
  {
    key: "a2phc",
    label: "A2PHC Bogura",
    description: "Access to Primary Healthcare · synthetic camp",
    ...DEMO_AREA_IDS.a2phc,
  },
  {
    key: "e4bl",
    label: "E4BL Hazaribagh",
    description: "Education for Better Life · synthetic centre",
    ...DEMO_AREA_IDS.e4bl,
  },
  {
    key: "com",
    label: "COM Head Office",
    description: "Central operational unit · synthetic office",
    ...DEMO_AREA_IDS.com,
  },
];

export const DEMO_PERMISSIONS: Readonly<Record<string, { id: string; code: string }>> = {
  create: { id: id(40), code: "finance.requisition.create" },
  submit: { id: id(41), code: "finance.requisition.submit" },
  review: { id: id(42), code: "finance.requisition.review" },
  approve: { id: id(43), code: "finance.requisition.approve" },
  disburse: { id: id(44), code: "finance.requisition.disburse" },
  expense: { id: id(45), code: "finance.expense.submit" },
  verify: { id: id(46), code: "finance.expense.verify" },
  post: { id: id(47), code: "finance.voucher.post" },
  reverse: { id: id(48), code: "finance.requisition.reverse" },
  read: { id: id(49), code: "finance.requisition.read" },
  cashbook: { id: id(50), code: "finance.cashbook.read" },
  dashboard: { id: id(51), code: "finance.dashboard.read" },
};

export const DEMO_ROLES: readonly {
  key: string;
  id: string;
  code: string;
  name: string;
  permissions: readonly string[];
  summary: string;
}[] = [
  {
    key: "requester",
    id: id(60),
    code: "SYN_DEMO_REQUESTER",
    name: "Synthetic Requester",
    permissions: ["create", "submit", "expense", "read"],
    summary: "Creates and submits requisitions and records expenditure",
  },
  {
    key: "coordinator",
    id: id(61),
    code: "SYN_DEMO_COORDINATOR",
    name: "Synthetic Coordinator",
    permissions: ["create", "submit", "review", "read"],
    summary: "Reviews submitted requisitions",
  },
  {
    key: "approver",
    id: id(62),
    code: "SYN_DEMO_APPROVER",
    name: "Synthetic Approver",
    permissions: ["approve", "read"],
    summary: "Gives independent budget and authority approval",
  },
  {
    key: "cashier",
    id: id(63),
    code: "SYN_DEMO_CASHIER",
    name: "Synthetic Cashier",
    permissions: ["disburse", "read"],
    summary: "Records approved cash advances",
  },
  {
    key: "finance",
    id: id(64),
    code: "SYN_DEMO_FINANCE",
    name: "Synthetic Finance Verifier",
    permissions: ["verify", "cashbook", "dashboard", "read"],
    summary: "Verifies expenditure and reads the cashbook and dashboard",
  },
  {
    key: "poster",
    id: id(65),
    code: "SYN_DEMO_POSTER",
    name: "Synthetic Voucher Poster",
    permissions: ["post", "reverse", "read"],
    summary: "Posts and reverses vouchers",
  },
  {
    key: "outsider",
    id: id(66),
    code: "SYN_DEMO_OUTSIDER",
    name: "Synthetic Unauthorized Identity",
    permissions: [],
    summary: "Holds an authenticated session but no finance scope grant",
  },
];

export const DEMO_ACTORS: readonly {
  key: string;
  userId: string;
  subject: string;
  email: string;
  displayName: string;
  roleKey: string;
  summary: string;
}[] = [
  {
    key: "requester",
    userId: id(22),
    subject: id(122),
    email: "requester@demo.invalid",
    displayName: "Synthetic Requester",
    roleKey: "requester",
    summary: "Create, submit and record expenditure",
  },
  {
    key: "coordinator",
    userId: id(23),
    subject: id(123),
    email: "coordinator@demo.invalid",
    displayName: "Synthetic Coordinator",
    roleKey: "coordinator",
    summary: "Coordinator review of submitted requisitions",
  },
  {
    key: "approver",
    userId: id(24),
    subject: id(124),
    email: "approver@demo.invalid",
    displayName: "Synthetic Approver",
    roleKey: "approver",
    summary: "Independent budget and authority approval",
  },
  {
    key: "cashier",
    userId: id(25),
    subject: id(125),
    email: "cashier@demo.invalid",
    displayName: "Synthetic Cashier",
    roleKey: "cashier",
    summary: "Advance disbursement and cash control",
  },
  {
    key: "finance",
    userId: id(26),
    subject: id(126),
    email: "finance@demo.invalid",
    displayName: "Synthetic Finance Verifier",
    roleKey: "finance",
    summary: "Expense verification, cashbook and dashboard",
  },
  {
    key: "poster",
    userId: id(27),
    subject: id(127),
    email: "poster@demo.invalid",
    displayName: "Synthetic Voucher Poster",
    roleKey: "poster",
    summary: "Voucher posting and controlled reversal",
  },
  {
    key: "outsider",
    userId: id(28),
    subject: id(128),
    email: "outsider@demo.invalid",
    displayName: "Synthetic Unauthorized Identity",
    roleKey: "outsider",
    summary: "No finance scope grant · denial demonstration",
  },
];

export const DEMO_DEFAULT_ACTOR = "requester";
export const DEMO_DEFAULT_AREA: DemoAreaKey = "a2phc";

export function findDemoActor(key: string) {
  return DEMO_ACTORS.find((actor) => actor.key === key) ?? null;
}

export function findDemoArea(key: string) {
  return DEMO_AREAS.find((area) => area.key === key) ?? null;
}
