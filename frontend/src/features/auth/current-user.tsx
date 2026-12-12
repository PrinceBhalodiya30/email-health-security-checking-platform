'use client';

import { createContext, useContext } from 'react';
import type { AuthUser } from './use-auth';

/**
 * Provided by the dashboard/admin shells (mounted once in the route-group
 * layouts) so pages can read the authenticated user without re-wrapping
 * themselves in a shell on every navigation.
 */
export const CurrentUserContext = createContext<AuthUser | null>(null);

export function useCurrentUser(): AuthUser {
  const user = useContext(CurrentUserContext);
  if (!user) {
    throw new Error('useCurrentUser must be used inside an authenticated shell.');
  }
  return user;
}
