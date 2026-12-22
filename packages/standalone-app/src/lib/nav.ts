import type { RouteId } from '$app/types';
import { mdiBackupRestore, mdiClock, mdiCog, mdiServerNetwork, mdiTabletCellphone, mdiViewDashboard } from '@mdi/js';

export type NavItem = {
  id: RouteId;
  title: string;
  icon: string;
};

export const nav: NavItem[] = [
  { id: '/', title: 'Overview', icon: mdiViewDashboard },
  { id: '/backups', title: 'Backups', icon: mdiBackupRestore },
  { id: '/devices', title: 'Devices', icon: mdiTabletCellphone },
  { id: '/schedules', title: 'Schedules', icon: mdiClock },
  { id: '/endpoints', title: 'Restic endpoints', icon: mdiServerNetwork },
  { id: '/settings', title: 'Settings', icon: mdiCog },
];
