import assert from 'node:assert/strict';
import test from 'node:test';
import { adminUserColumns, adminUserRole, sortAdminUsers, type AdminMember } from '../src/admin-users-sort.ts';

function member(overrides: Partial<AdminMember>): AdminMember {
  return {
    id: 0, username: '', displayName: '', isAdmin: false, active: true, acceptedTerms: false, lastActiveAt: null,
    isOperator: false, operatorManaged: false, notificationsEnabled: false, notificationCategories: [], pushDeviceCount: 0,
    scheduleSet: false, hasSobrietyDate: false, hasPhone: false, hasEmail: false, ...overrides,
  };
}

function sort(label: string, members: AdminMember[], direction: 'ascending' | 'descending') {
  const column = adminUserColumns.find(column => column.label === label);
  assert.ok(column);
  return sortAdminUsers(members, column.value, direction).map(member => member.id);
}

test('sorts names and usernames case-insensitively, preserving ties and the source order', () => {
  const members = [
    member({ id: 1, displayName: 'Zelda', username: 'bravo' }),
    member({ id: 2, displayName: 'alice', username: 'Charlie' }),
    member({ id: 3, displayName: 'Alice', username: 'alpha' }),
  ];
  assert.deepEqual(sort('Display name', members, 'ascending'), [2, 3, 1]);
  assert.deepEqual(sort('Display name', members, 'descending'), [1, 2, 3]);
  assert.deepEqual(sort('Username', members, 'ascending'), [3, 1, 2]);
  assert.deepEqual(members.map(member => member.id), [1, 2, 3]);
});

test('sorts timestamps by instant and keeps missing activity last in both directions', () => {
  const members = [
    member({ id: 1, lastActiveAt: '2026-01-05T08:00:00Z' }),
    member({ id: 2 }),
    member({ id: 3, lastActiveAt: '2026-01-05T01:00:00-08:00' }),
    member({ id: 4 }),
  ];
  assert.deepEqual(sort('Last active', members, 'ascending'), [1, 3, 2, 4]);
  assert.deepEqual(sort('Last active', members, 'descending'), [3, 1, 2, 4]);
});

test('sorts device counts numerically and uses the displayed role and status values', () => {
  const members = [
    member({ id: 1, pushDeviceCount: 10, active: false, hasPhone: true, hasEmail: true }),
    member({ id: 2, pushDeviceCount: 2, isAdmin: true, scheduleSet: true, hasSobrietyDate: true }),
  ];
  for (const label of ['Push devices', 'Role', 'Deactivated', 'Phone number', 'Email']) {
    assert.deepEqual(sort(label, members, 'ascending'), [2, 1], label);
  }
  for (const label of ['Schedule set', 'Sobriety date']) {
    assert.deepEqual(sort(label, members, 'ascending'), [1, 2], label);
  }
});

test('sorts notification categories independently of each other and the overall enabled flag', () => {
  const members = [
    member({ id: 1, notificationsEnabled: true, notificationCategories: ['direct'] }),
    member({ id: 2, notificationsEnabled: true, notificationCategories: ['checkin'] }),
  ];
  assert.deepEqual(sort('DMs', members, 'ascending'), [2, 1]);
  assert.deepEqual(sort('Check-ins', members, 'ascending'), [1, 2]);
  assert.deepEqual(sort('Check-ins', members, 'descending'), [2, 1]);
});

test('shows a configured Operator as a distinct role from crew admins', () => {
  const operator = member({ id: 1, isAdmin: true, isOperator: true, operatorManaged: true });
  const admin = member({ id: 2, isAdmin: true });
  assert.equal(adminUserRole(operator), 'Operator');
  assert.equal(adminUserRole(admin), 'Admin');
  assert.deepEqual(sort('Role', [operator, admin], 'ascending'), [2, 1]);
});

test('sorts current terms acceptance in both directions', () => {
  const members = [member({ id: 1, acceptedTerms: true }), member({ id: 2, acceptedTerms: false })];
  assert.deepEqual(sort('TOS', members, 'ascending'), [2, 1]);
  assert.deepEqual(sort('TOS', members, 'descending'), [1, 2]);
});
