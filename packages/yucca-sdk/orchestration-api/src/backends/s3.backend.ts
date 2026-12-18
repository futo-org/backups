/* eslint-disable @typescript-eslint/require-await */

import {
  RepositoryCreateRequestDto,
  RepositoryCreateResponseDto,
  RepositoryGetResponseDto,
  RepositoryListResponseDto,
  RepositoryUpdateRequestDto,
  RepositoryUpdateResponseDto,
  RepositoryWithMetricsDto,
  TicketCreateRequestDto,
  TicketCreateResponseDto,
} from '@futo-org/backups-api-client';
import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { BackendType } from '../enum.js';
import type { TrafficCounter } from '../proxy/resticProxy.js';
import { BackendConfiguration } from '../schema/tables/backend.table.js';
import { Backend, ResticEndpoint } from './backend.js';
import { LOCAL_METADATA_FILE_NAME } from './local.metadata.js';
import {
  explainS3Error,
  normalizeS3Endpoint,
  S3_DEFAULT_REGION,
  S3Client,
  s3DirectoryKey,
  s3ObjectKey,
  s3Path,
  S3RequestError,
} from './s3.client.js';

const UNKNOWN_REPOSITORY_NAME = 'Unknown';
const S3_REACHABLE_TIMEOUT_MS = 15_000;

const S3MetadataSchema = z.object({
  name: z.string().optional().catch(undefined),
  connectionType: z.string().optional().catch(undefined),
});

const S3MetadataContentSchema = z.record(z.string(), z.unknown());

type S3Metadata = z.infer<typeof S3MetadataSchema>;

export type S3BackendConfiguration = BackendConfiguration & { type: BackendType.S3 };

export const describeS3Backend = ({ endpoint, bucket, prefix }: S3BackendConfiguration) =>
  [normalizeS3Endpoint(endpoint), bucket, s3ObjectKey({ prefix })].filter((part) => part.length > 0).join('/');

export class S3Backend extends Backend {
  private readonly client: S3Client;

  constructor(
    protected readonly configuration: S3BackendConfiguration,
    fetcher: typeof fetch = fetch,
    pageSize?: number,
    private readonly reachableTimeoutMs = S3_REACHABLE_TIMEOUT_MS,
  ) {
    super(configuration);
    this.client = new S3Client(configuration, fetcher, pageSize);
  }

  isBackupCapable(): boolean {
    return true;
  }

  isMetricsCapable(): boolean {
    return false;
  }

  isDeleteCapable(): boolean {
    return true;
  }

  async checkOnline(signal?: AbortSignal): Promise<void> {
    const timeout = AbortSignal.timeout(this.reachableTimeoutMs);
    await this.client.check(signal ? AbortSignal.any([signal, timeout]) : timeout);
  }

  async verifySession(signal?: AbortSignal): Promise<void> {
    try {
      await this.checkOnline(signal);
    } catch (error) {
      signal?.throwIfAborted();
      throw new Error(`${describeS3Backend(this.configuration)}: ${explainS3Error(error)}`, { cause: error });
    }
  }

  private repositoryKey(id: string) {
    if (id.length === 0 || id.includes('/') || id === '.' || id === '..') {
      throw new Error(`Invalid repository id ${id}`);
    }
    return s3ObjectKey(this.configuration, id);
  }

  private metadataKey(id: string) {
    return `${this.repositoryKey(id)}/${LOCAL_METADATA_FILE_NAME}`;
  }

  private async readMetadataContent(id: string): Promise<Record<string, unknown> | undefined> {
    const text = await this.client.getText(this.metadataKey(id));
    if (text === undefined) {
      return;
    }
    try {
      return S3MetadataContentSchema.parse(JSON.parse(text));
    } catch {
      return {};
    }
  }

  private async readMetadata(id: string): Promise<S3Metadata> {
    return S3MetadataSchema.parse((await this.readMetadataContent(id)) ?? {});
  }

  private async updateMetadata(id: string, changes: S3Metadata) {
    const content = { ...(await this.readMetadataContent(id)), ...changes };
    await this.client.putText(this.metadataKey(id), JSON.stringify(content));
  }

  private toRepository(id: string, { name, connectionType }: S3Metadata): RepositoryWithMetricsDto {
    return {
      id,
      name: name ?? UNKNOWN_REPOSITORY_NAME,
      worm: false,
      siteCode: null,
      storageClusterCode: null,
      connectionId: '',
      connectionType: connectionType ?? BackendType.S3,
      metrics: {
        sizeBytes: 0,
      },
      schedule: null,
    };
  }

  private assertNotWorm(worm: boolean | undefined) {
    if (worm) {
      throw new BadRequestException('Write-once backups are not available on S3 storage');
    }
  }

  async createRepository(dto: RepositoryCreateRequestDto): Promise<RepositoryCreateResponseDto> {
    this.assertNotWorm(dto.worm);
    const id = randomUUID();
    const metadata = { name: dto.name, connectionType: this.configuration.connectionType };
    await this.updateMetadata(id, metadata);

    return {
      repository: this.toRepository(id, metadata),
    };
  }

  async updateRepository(id: string, dto: RepositoryUpdateRequestDto): Promise<RepositoryUpdateResponseDto> {
    this.assertNotWorm(dto.worm);
    if (dto.name !== undefined) {
      await this.updateMetadata(id, { name: dto.name });
    }

    return {
      repository: this.toRepository(id, await this.readMetadata(id)),
    };
  }

  async getRepository(id: string): Promise<RepositoryGetResponseDto> {
    if (!(await this.existsInBucket(`${this.repositoryKey(id)}/`))) {
      throw new S3RequestError(404, 'NoSuchRepository', `Repository ${id} does not exist`);
    }

    return {
      repository: this.toRepository(id, await this.readMetadata(id)),
    };
  }

  private async existsInBucket(prefix: string) {
    try {
      return await this.client.exists(prefix);
    } catch (error) {
      if (error instanceof S3RequestError && error.code === 'NoSuchBucket') {
        throw new S3RequestError(502, error.code, error.message);
      }
      throw error;
    }
  }

  async getRepositories(): Promise<RepositoryListResponseDto> {
    const directory = s3DirectoryKey(this.configuration);
    const prefixes = await this.client.listPrefixes(directory);
    const ids = prefixes.map((prefix) => prefix.slice(directory.length).replace(/\/$/, '')).filter(Boolean);

    const found = await Promise.all(ids.map(async (id) => this.findRepository(id)));
    return { repositories: found.filter((repository) => repository !== undefined) };
  }

  private async findRepository(id: string) {
    const content = await this.readMetadataContent(id);
    if (content === undefined && !(await this.client.exists(`${this.repositoryKey(id)}/`))) {
      return;
    }
    return this.toRepository(id, S3MetadataSchema.parse(content ?? {}));
  }

  async deleteRepository(id: string): Promise<void> {
    await this.client.deleteAll(`${this.repositoryKey(id)}/`);
  }

  async createTicket(_dto: TicketCreateRequestDto): Promise<TicketCreateResponseDto> {
    throw new Error('Invalid backend for method');
  }

  async getResticEndpoint(id: string): Promise<ResticEndpoint> {
    const { endpoint, bucket, region, accessKeyId, secretAccessKey, insecureTls } = this.configuration;
    return {
      repository: `s3:${normalizeS3Endpoint(endpoint)}/${s3Path(bucket, this.repositoryKey(id))}`,
      environment: {
        AWS_ACCESS_KEY_ID: accessKeyId,
        AWS_SECRET_ACCESS_KEY: secretAccessKey,
        AWS_DEFAULT_REGION: region || S3_DEFAULT_REGION,
      },
      ...(insecureTls && { insecureTls }),
    };
  }

  async getTrafficCounter(): Promise<TrafficCounter | undefined> {
    return undefined;
  }

  submitMetricBackupStart(): void {
    throw new Error('not capable');
  }

  submitMetricBackupEnd(): void {
    throw new Error('not capable');
  }

  reportSchedule(): Promise<void> {
    throw new Error('not capable');
  }

  submitMetricRepositorySize(): void {
    throw new Error('not capable');
  }

  submitStructuredLog(): void {
    throw new Error('not capable');
  }
}
