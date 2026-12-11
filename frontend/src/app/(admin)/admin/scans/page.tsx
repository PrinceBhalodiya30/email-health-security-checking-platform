'use client';

import { AdminShell } from '@/components/layout/admin-shell';
import { AdminScansManagement } from '@/features/admin/components/admin-scans-management';

export default function AdminScansPage() {
  return (
    <AdminShell title="Domain Scans">
      {() => <AdminScansManagement />}
    </AdminShell>
  );
}
