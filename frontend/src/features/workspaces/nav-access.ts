import type { WorkspaceRole } from './use-active-workspace';

/**
 * Who may see a sidebar entry. Mirrors what the backend enforces:
 * - 'any':   every workspace role (read-only pages stay visible to VIEWER;
 *            their write actions are hidden inside the page and refused by the API).
 * - 'admin': OWNER/ADMIN only (the API requires admin rights for these pages).
 */
export type NavAccess = 'any' | 'admin';

/** An unknown role (still loading) fails closed for restricted entries. */
export function canSeeNavItem(
  access: NavAccess,
  role: WorkspaceRole | null,
): boolean {
  if (access === 'any') return true;
  return role === 'OWNER' || role === 'ADMIN';
}
