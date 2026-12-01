import type { RouteId } from '$app/types';
import { mdiBackupRestore, mdiClock, mdiCog, mdiServerNetwork, mdiViewDashboard } from '@mdi/js';

export type NavItem = {
  id: RouteId;
  title: string;
  icon: string;
};

export const nav: NavItem[] = [
  { id: '/', title: 'Dashboard', icon: mdiViewDashboard },
  { id: '/backups', title: 'Backups', icon: mdiBackupRestore },
  { id: '/schedules', title: 'Schedules', icon: mdiClock },
  { id: '/endpoints', title: 'Restic Endpoints', icon: mdiServerNetwork },
  { id: '/settings', title: 'Configure', icon: mdiCog },
];
