import { canSeeNavItem } from '@/features/workspaces/nav-access';

describe('canSeeNavItem', () => {
  it.each(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', null] as const)(
    'shows unrestricted pages to %s',
    (role) => {
      expect(canSeeNavItem('any', role)).toBe(true);
    },
  );

  it.each([
    ['OWNER', true],
    ['ADMIN', true],
    ['MEMBER', false],
    ['VIEWER', false],
    [null, false],
  ] as const)('admin-only pages for %s -> %s', (role, expected) => {
    expect(canSeeNavItem('admin', role)).toBe(expected);
  });
});
