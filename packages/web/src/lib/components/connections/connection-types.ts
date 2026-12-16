import { mdiImageMultiple, mdiLaptop, mdiLinux, mdiServer } from '@mdi/js';

export type ConnectionTypeMeta = {
  type: string;
  label: string;
  icon: string;
  description: string;
  limitation: string;
  docsUrl?: string;
  addable: boolean;
};

export const CONNECTION_TYPES: ConnectionTypeMeta[] = [
  {
    type: 'immich',
    label: 'Immich',
    icon: mdiImageMultiple,
    description: 'Back up an Immich instance: photos, videos and the database.',
    limitation:
      'Added automatically when you connect FUTO Backups from the Immich app; not created here.',
    docsUrl: 'https://docs.futo.cloud/getting-started/immich',
    addable: false,
  },
  {
    type: 'standalone',
    label: 'Standalone',
    icon: mdiServer,
    description:
      'Back up files from a machine running the standalone FUTO Backups app.',
    limitation:
      'Added automatically when you connect FUTO Backups from the standalone app; not created here.',
    docsUrl: 'https://docs.futo.cloud/getting-started/standalone',
    addable: false,
  },
  {
    type: 'macos',
    label: 'Mac',
    icon: mdiLaptop,
    description:
      'Back up files and folders from a Mac running the FUTO Backups app.',
    limitation:
      'Added automatically when you sign in from the FUTO Backups Mac app; not created here.',
    docsUrl: 'https://docs.futo.cloud/getting-started/mac',
    addable: false,
  },
  {
    type: 'windows',
    label: 'Windows PC',
    icon: mdiLaptop,
    description:
      'Back up files and folders from a Windows PC running the FUTO Backups app.',
    limitation:
      'Added automatically when you sign in from the FUTO Backups Windows app; not created here.',
    docsUrl: 'https://docs.futo.cloud/getting-started/windows',
    addable: false,
  },
  {
    type: 'linux',
    label: 'Linux computer',
    icon: mdiLinux,
    description:
      'Back up files and folders from a Linux computer running the FUTO Backups app.',
    limitation:
      'Added automatically when you sign in from the FUTO Backups Linux app; not created here.',
    addable: false,
  },
];
