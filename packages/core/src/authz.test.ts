import { describe, expect, it } from 'vitest';
import {
  authorize,
  MEMBER_ROLES,
  PERMISSIONS,
  permissionsForRole,
  ROLE_PERMISSIONS,
  type MemberRole,
  type Permission,
} from './authz.ts';

// Table-driven role matrix: every role against every permission.
const EXPECTED: Record<MemberRole, readonly Permission[]> = {
  viewer: [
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
  ],
  admin: [
    'tickets.read',
    'tickets.write',
    'approvals.read',
    'approvals.decide',
    'actions.mark_done',
    'policy.read',
    'policy.edit',
    'autonomy.read',
    'audit.read',
    'audit.export',
    'docs.read',
    'docs.manage',
    'customers.read',
    'customers.manage',
    'channels.read',
    'keys.read',
    'keys.manage',
    'members.read',
    'billing.view',
  ],
  owner: [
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
  ],
};

describe('authorize role matrix', () => {
  for (const role of MEMBER_ROLES) {
    it(`${role} matches the expected permission set exactly`, () => {
      expect([...permissionsForRole(role)].sort()).toEqual([...EXPECTED[role]].sort());
      for (const permission of PERMISSIONS) {
        expect(authorize(role, permission)).toBe(EXPECTED[role].includes(permission));
      }
    });
  }

  it('viewer cannot write anything', () => {
    const writePermissions = PERMISSIONS.filter(p => !p.endsWith('.read') && p !== 'billing.view');
    for (const permission of writePermissions) {
      expect(authorize('viewer', permission)).toBe(false);
    }
  });

  it('admin cannot activate policy, edit autonomy, manage channels, approver keys or members', () => {
    for (const permission of [
      'policy.activate',
      'autonomy.edit',
      'channels.manage',
      'keys.approver',
      'members.manage',
    ] as const) {
      expect(authorize('admin', permission)).toBe(false);
      expect(authorize('owner', permission)).toBe(true);
    }
  });

  it('ROLE_PERMISSIONS covers every role', () => {
    for (const role of MEMBER_ROLES) {
      expect(ROLE_PERMISSIONS[role]).toBeDefined();
    }
  });
});
