export const MEMBER_ROLES = ['viewer', 'admin', 'owner'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const PERMISSIONS = [
  'tickets.read',
  'tickets.write',
  'approvals.read',
  'approvals.decide',
  'actions.mark_done',
  'policy.read',
  'policy.edit',
  'policy.activate',
  'autonomy.read',
  'autonomy.edit',
  'audit.read',
  'audit.export',
  'docs.read',
  'docs.manage',
  'customers.read',
  'customers.manage',
  'channels.read',
  'channels.manage',
  'keys.read',
  'keys.manage',
  'keys.approver',
  'members.read',
  'members.manage',
  'billing.view',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const READ_PERMISSIONS: readonly Permission[] = [
  'tickets.read',
  'approvals.read',
  'policy.read',
  'autonomy.read',
  'audit.read',
  'docs.read',
  'customers.read',
  'channels.read',
  'keys.read',
  'members.read',
  'billing.view',
];

const ADMIN_PERMISSIONS: readonly Permission[] = [
  ...READ_PERMISSIONS,
  'tickets.write',
  'approvals.decide',
  'actions.mark_done',
  'policy.edit',
  'audit.export',
  'docs.manage',
  'customers.manage',
  'keys.manage',
];

const OWNER_PERMISSIONS: readonly Permission[] = [
  ...ADMIN_PERMISSIONS,
  'policy.activate',
  'autonomy.edit',
  'channels.manage',
  'keys.approver',
  'members.manage',
];

export const ROLE_PERMISSIONS: Record<MemberRole, readonly Permission[]> = {
  viewer: READ_PERMISSIONS,
  admin: ADMIN_PERMISSIONS,
  owner: OWNER_PERMISSIONS,
};

export function authorize(role: MemberRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function permissionsForRole(role: MemberRole): readonly Permission[] {
  return ROLE_PERMISSIONS[role];
}
