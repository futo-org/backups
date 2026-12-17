import {
  mdiAccountCheckOutline,
  mdiAccountMultipleOutline,
  mdiBullhornOutline,
  mdiCogOutline,
  mdiDatabaseOutline,
  mdiEmailEditOutline,
  mdiEmailMultipleOutline,
  mdiEmailOffOutline,
  mdiFlagOutline,
  mdiFlaskOutline,
  mdiForumOutline,
  mdiGiftOutline,
  mdiMagnify,
  mdiTicketConfirmationOutline,
  mdiViewDashboardOutline,
} from '@mdi/js';

export interface NavItem {
  title: string;
  href: string;
  icon: string;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

export const navigation: NavGroup[] = [
  {
    title: 'Accounts',
    items: [
      { title: 'Overview', href: '/', icon: mdiViewDashboardOutline },
      { title: 'Users', href: '/users', icon: mdiAccountMultipleOutline },
      {
        title: 'Repositories',
        href: '/repositories',
        icon: mdiDatabaseOutline,
      },
      { title: 'Free storage', href: '/billing', icon: mdiGiftOutline },
    ],
  },
  {
    title: 'Access',
    items: [
      { title: 'Allowlist', href: '/allowlist', icon: mdiAccountCheckOutline },
      {
        title: 'Invite codes',
        href: '/invite-codes',
        icon: mdiTicketConfirmationOutline,
      },
      {
        title: 'Discord invites',
        href: '/discord-invites',
        icon: mdiForumOutline,
      },
      { title: 'Feature flags', href: '/features', icon: mdiFlagOutline },
      { title: 'Testing groups', href: '/testing-groups', icon: mdiFlaskOutline },
    ],
  },
  {
    title: 'Communication',
    items: [
      {
        title: 'Compose email',
        href: '/email/compose',
        icon: mdiEmailEditOutline,
      },
      {
        title: 'Email campaigns',
        href: '/email/campaigns',
        icon: mdiEmailMultipleOutline,
      },
      { title: 'Suppressions', href: '/email/suppressions', icon: mdiEmailOffOutline },
      { title: 'Announcements', href: '/announcements', icon: mdiBullhornOutline },
    ],
  },
  {
    title: 'Operations',
    items: [
      { title: 'Columbo', href: '/columbo', icon: mdiMagnify },
      { title: 'Settings', href: '/settings', icon: mdiCogOutline },
    ],
  },
];

export const isActive = (pathname: string, href: string) =>
  href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
