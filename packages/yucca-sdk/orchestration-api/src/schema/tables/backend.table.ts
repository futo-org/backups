import { Column, type Generated, PrimaryColumn, Table } from '@immich/sql-tools';
import { BackendType } from '../../enum.js';

export type BackendConfiguration =
  | {
      /**
       * Yucca backup backend
       *
       * * Discovers repositories by API
       * * Repository ID used in API
       */
      type: BackendType.Yucca;
      url?: string;
      accessToken: string;
      userId?: string;
    }
  | {
      /**
       * Local backup backend
       *
       * * Discovers repositories by folder listing
       * * Repository ID corresponds to `${path}/${id}`
       */
      type: BackendType.Local;
      path: string;
    }
  | {
      /**
       * S3 backup backend
       *
       * * Discovers repositories by listing `${prefix}/` in the bucket
       * * Repository ID corresponds to `${prefix}/${id}`
       */
      type: BackendType.S3;
      endpoint: string;
      region: string;
      bucket: string;
      prefix?: string;
      accessKeyId: string;
      secretAccessKey: string;
      connectionType?: string;
      insecureTls?: boolean;
    };

@Table({ name: 'futo_backups_backends' })
export class BackendTable {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @Column({ type: 'jsonb' })
  configuration!: BackendConfiguration;
}
