/** Seller-friendly names for workspace roles. The API values stay unchanged. */
export const ROLE_LABEL: Record<string, string> = {
  OWNER: 'Owner',
  ADMIN: 'Admin',
  MEMBER: 'Team member',
  VIEWER: 'View only',
};

export function roleLabel(role: string): string {
  return ROLE_LABEL[role] ?? role;
}
