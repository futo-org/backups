import * as yuccaApiClient from '@futo-org/backups-api-client';
import * as orchestrationApiClient from './fetch-client';
import { setHost, type YuccaHost } from './host';
import { setYuccaLanguage } from './i18n';

export type YuccaApi = 'orchestrator' | 'customer';

type GetRepositories =
  () => Promise<orchestrationApiClient.RepositoryListResponseDto>;

type GetBillableBytes = () => Promise<number>;

type GetAnnouncements = () => Promise<orchestrationApiClient.AnnouncementDto[]>;

type GetFeatures = () => Promise<Record<string, boolean>>;

export type YuccaBilling = {
  startsAt: string | null;
  started: boolean;
  estimate: { amount: number; currency: string } | null;
};

type GetBilling = () => Promise<YuccaBilling>;

export type YuccaProvider = {
  api: YuccaApi;
  host: YuccaHost;
  baseUrl: string;
  getRepositories: GetRepositories;
  getBillableBytes: GetBillableBytes;
  getAnnouncements: GetAnnouncements;
  getFeatures: GetFeatures;
  getBilling: GetBilling;
};

export type YuccaOptions = {
  api: YuccaApi;
  host?: YuccaHost;
  baseUrl?: string;
  language: string;
};

const clients = {
  orchestrator: orchestrationApiClient,
  customer: yuccaApiClient,
};

const repositoryListers = {
  orchestrator: () => orchestrationApiClient.futoBackupsGetRepositories(),
  customer: () => yuccaApiClient.getRepositories(),
};

const billableBytesReaders: Record<YuccaApi, GetBillableBytes> = {
  orchestrator: () =>
    orchestrationApiClient
      .futoBackupsGetUsage()
      .then(({ billableBytes }) => billableBytes),
  customer: () =>
    yuccaApiClient
      .listConnections()
      .then(({ connections }) =>
        connections.reduce((sum, { billableBytes }) => sum + billableBytes, 0),
      ),
};

const readWebAnnouncements: GetAnnouncements = () =>
  yuccaApiClient.listAnnouncements('web').then(({ items }) => items);

const announcementReaders: Record<
  YuccaApi,
  (host: YuccaHost) => GetAnnouncements
> = {
  orchestrator: (host) => () =>
    orchestrationApiClient
      .futoBackupsGetAnnouncements(host)
      .then(({ items }) => items),
  customer: () => readWebAnnouncements,
};

const featureReaders: Record<YuccaApi, GetFeatures> = {
  orchestrator: () =>
    orchestrationApiClient
      .futoBackupsGetFeatures()
      .then(({ features }) => features),
  customer: () => yuccaApiClient.getAuth().then(({ features }) => features),
};

const toYuccaBilling = ({
  enabled,
  startsAt,
  started,
  estimate,
}: Pick<
  orchestrationApiClient.BillingDto,
  'enabled' | 'startsAt' | 'started' | 'estimate'
>): YuccaBilling =>
  enabled
    ? {
        startsAt,
        started,
        estimate: estimate && {
          amount: estimate.amount,
          currency: estimate.currency,
        },
      }
    : { startsAt: null, started: false, estimate: null };

const billingReaders: Record<YuccaApi, GetBilling> = {
  orchestrator: () =>
    orchestrationApiClient.futoBackupsGetBilling().then(toYuccaBilling),
  customer: () => yuccaApiClient.getBilling().then(toYuccaBilling),
};

const KEY = '__yucca_provider__';

export const configureYucca = ({
  api,
  host = 'immich',
  baseUrl,
  language,
}: YuccaOptions): YuccaProvider => {
  const client = clients[api];
  if (baseUrl !== undefined) {
    client.defaults.baseUrl = baseUrl;
  }

  const provider: YuccaProvider = {
    api,
    host,
    baseUrl: client.defaults.baseUrl.replace(/\/$/, ''),
    getRepositories: repositoryListers[api] as GetRepositories,
    getBillableBytes: billableBytesReaders[api],
    getAnnouncements: announcementReaders[api](host),
    getFeatures: featureReaders[api],
    getBilling: billingReaders[api],
  };
  (globalThis as any)[KEY] = provider;
  setHost(host);
  void setYuccaLanguage(language);
  return provider;
};

export const getProvider = (): YuccaProvider => {
  const provider = (globalThis as any)[KEY] as YuccaProvider | undefined;
  if (!provider) {
    throw new Error(
      'Yucca is not configured: call configureYucca() before rendering any component',
    );
  }
  return provider;
};
