'use client';

import { useCurrentUser } from '@/features/auth/current-user';
import { AdminUsersManagement } from '@/features/admin/components/admin-users-management';

export default function AdminUsersPage() {
  const user = useCurrentUser();
  return (
    <AdminUsersManagement currentUser={user} />
  );
}
