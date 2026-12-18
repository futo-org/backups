import { AwsClient } from 'aws4fetch';
import { Agent, type Dispatcher } from 'undici';

export const S3_DEFAULT_REGION = 'us-east-1';

export type S3Location = {
  endpoint: string;
  region: string;
  bucket: string;
  prefix?: string;
  accessKeyId: string;
  secretAccessKey: string;
  insecureTls?: boolean;
};

export type S3ListPage = {
  keys: string[];
  prefixes: string[];
  truncated: boolean;
};

type S3SendOptions = { body?: string; signal?: AbortSignal; allowMissing?: boolean };

export class S3RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const decodeXml = (value: string) =>
  value.replaceAll(/&(#x[\da-f]+|#\d+|\w+);/gi, (entity, name: string) => {
    if (name.startsWith('#x') || name.startsWith('#X')) {
      return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    }
    if (name.startsWith('#')) {
      return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
    }
    return XML_ENTITIES[name] ?? entity;
  });

const xmlElements = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(String.raw`<${tag}(?:\s[^>]*)?>([\s\S]*?)</${tag}>`, 'g'))].map((match) => match[1]);

const xmlValues = (xml: string, tag: string) => xmlElements(xml, tag).map((value) => decodeXml(value));

const invalidResponse = (message: string) => new S3RequestError(502, 'InvalidResponse', message);

export const parseListObjects = (xml: string): S3ListPage => {
  if (!/<ListBucketResult[\s>]/.test(xml)) {
    throw invalidResponse('The storage did not answer with a bucket listing');
  }
  return {
    keys: xmlElements(xml, 'Contents').flatMap((entry) => xmlValues(entry, 'Key')),
    prefixes: xmlElements(xml, 'CommonPrefixes').flatMap((entry) => xmlValues(entry, 'Prefix')),
    truncated: xmlValues(xml, 'IsTruncated')[0] === 'true',
  };
};

export const compareS3Keys = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

export const nextStartAfter = ({ keys, prefixes }: Pick<S3ListPage, 'keys' | 'prefixes'>, delimiter?: string) => {
  const last = [...keys, ...prefixes].toSorted(compareS3Keys).at(-1);
  if (last === undefined || !delimiter || !last.endsWith(delimiter)) {
    return last;
  }
  return last.slice(0, -1) + String.fromCodePoint(delimiter.codePointAt(0)! + 1);
};

export const normalizeS3Prefix = (prefix: string | undefined) =>
  (prefix ?? '').replaceAll(/\/{2,}/g, '/').replaceAll(/^\/|\/$/g, '');

export const assertS3Prefix = (prefix: string) => {
  if (/\p{Cc}/u.test(prefix)) {
    throw new Error('The folder cannot contain control characters.');
  }
  if (prefix.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw new Error('The folder cannot contain . or .. as a part of its path.');
  }
};

export const normalizeS3Endpoint = (endpoint: string) => {
  const trimmed = endpoint.trim().replace(/\/+$/, '');
  return /^[a-z][\d+.a-z-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
};

export const assertS3Endpoint = (endpoint: string) => {
  if (!URL.canParse(endpoint)) {
    throw new Error(`${endpoint} is not a URL`);
  }
  const { protocol, pathname, search, hash, username, password } = new URL(endpoint);
  if (!['http:', 'https:'].includes(protocol) || pathname !== '/' || search || hash || username || password) {
    throw new Error('The S3 endpoint must be only the server address, like https://s3.example.com');
  }
};

export const s3ObjectKey = (location: Pick<S3Location, 'prefix'>, ...parts: string[]) =>
  [normalizeS3Prefix(location.prefix), ...parts].filter((part) => part.length > 0).join('/');

export const s3DirectoryKey = (location: Pick<S3Location, 'prefix'>, ...parts: string[]) => {
  const key = s3ObjectKey(location, ...parts);
  return key ? `${key}/` : '';
};

export const s3Path = (bucket: string, key: string) =>
  [bucket, ...key.split('/')].map((part) => encodeURIComponent(part)).join('/');

const S3_REQUEST_TIMEOUT_MS = 60_000;

let insecureTlsAgent: Agent | undefined;

const insecureTlsDispatcher = () => (insecureTlsAgent ??= new Agent({ connect: { rejectUnauthorized: false } }));

const release = async (response: Response) => {
  await response.body?.cancel();
};

export class S3Client {
  private readonly aws: AwsClient;
  private readonly endpoint: string;
  private readonly dispatcher?: Dispatcher;

  constructor(
    private readonly location: S3Location,
    private readonly fetcher: typeof fetch = fetch,
    private readonly pageSize?: number,
    private readonly requestTimeoutMs = S3_REQUEST_TIMEOUT_MS,
  ) {
    this.endpoint = normalizeS3Endpoint(location.endpoint);
    this.aws = new AwsClient({
      accessKeyId: location.accessKeyId,
      secretAccessKey: location.secretAccessKey,
      region: location.region || S3_DEFAULT_REGION,
      service: 's3',
    });
    if (location.insecureTls) {
      this.dispatcher = insecureTlsDispatcher();
    }
  }

  private url(key = '', query: Record<string, string | undefined> = {}) {
    const url = new URL(`${this.endpoint}/${s3Path(this.location.bucket, key)}`);
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) {
        url.searchParams.set(name, value);
      }
    }
    return url.toString();
  }

  private async send(method: string, url: string, { body, signal, allowMissing = false }: S3SendOptions = {}) {
    const request = await this.aws.sign(url, { method, body });
    const timeout = AbortSignal.timeout(this.requestTimeoutMs);
    const init: RequestInit & { dispatcher?: Dispatcher } = {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      dispatcher: this.dispatcher,
    };
    const response = await this.fetcher(request, init);
    if (!response.ok && !(allowMissing && response.status === 404)) {
      const text = await response.text();
      const code = xmlValues(text, 'Code')[0];
      const message = xmlValues(text, 'Message')[0];
      throw new S3RequestError(response.status, code, message ?? code ?? `S3 request failed with ${response.status}`);
    }
    return response;
  }

  async listPage(
    prefix: string,
    options: { delimiter?: string; startAfter?: string; maxKeys?: number; signal?: AbortSignal } = {},
  ) {
    const response = await this.send(
      'GET',
      this.url('', {
        'list-type': '2',
        prefix,
        delimiter: options.delimiter,
        'start-after': options.startAfter,
        'max-keys': options.maxKeys?.toString(),
      }),
      { signal: options.signal, allowMissing: true },
    );
    if (response.status === 404) {
      await release(response);
      throw new S3RequestError(404, 'NoSuchBucket', `Bucket ${this.location.bucket} does not exist`);
    }
    const page = parseListObjects(await response.text());
    const next = page.truncated ? nextStartAfter(page, options.delimiter) : undefined;
    if (
      page.truncated &&
      (next === undefined || (options.startAfter !== undefined && compareS3Keys(next, options.startAfter) <= 0))
    ) {
      throw invalidResponse('The storage kept returning the same page of its bucket listing');
    }
    return {
      keys: page.keys.filter((key) => key.startsWith(prefix)),
      prefixes: page.prefixes.filter((listed) => listed.startsWith(prefix) && listed !== prefix),
      next,
    };
  }

  async *list(prefix: string, delimiter?: string) {
    let startAfter: string | undefined;
    do {
      const page = await this.listPage(prefix, { delimiter, startAfter, maxKeys: this.pageSize });
      yield page;
      startAfter = page.next;
    } while (startAfter !== undefined);
  }

  async listPrefixes(prefix: string) {
    const prefixes: string[] = [];
    for await (const page of this.list(prefix, '/')) {
      prefixes.push(...page.prefixes);
    }
    return prefixes;
  }

  async exists(prefix: string) {
    const page = await this.listPage(prefix, { maxKeys: 1 });
    return page.keys.length > 0;
  }

  async getText(key: string) {
    const response = await this.send('GET', this.url(key), { allowMissing: true });
    if (response.status === 404) {
      await release(response);
      return;
    }
    return await response.text();
  }

  async putText(key: string, body: string) {
    await release(await this.send('PUT', this.url(key), { body }));
  }

  async delete(key: string) {
    await release(await this.send('DELETE', this.url(key), { allowMissing: true }));
  }

  async deleteAll(prefix: string) {
    let previous: string | undefined;
    for (;;) {
      const deleted: string[] = [];
      for await (const { keys } of this.list(prefix)) {
        await this.deleteKeys(keys);
        deleted.push(...keys);
      }
      if (deleted.length === 0) {
        return;
      }
      const listed = deleted.join('\n');
      if (listed === previous) {
        throw new S3RequestError(409, 'DeleteIgnored', `The storage kept ${deleted[0]} after deleting it`);
      }
      previous = listed;
    }
  }

  private async deleteKeys(listed: string[], concurrency = 16) {
    const keys = [...listed];
    await Promise.all(
      Array.from({ length: Math.min(concurrency, keys.length) }, async () => {
        for (let key = keys.pop(); key !== undefined; key = keys.pop()) {
          await this.delete(key);
        }
      }),
    );
  }

  async check(signal?: AbortSignal) {
    await this.listPage(s3DirectoryKey(this.location), { maxKeys: 1, signal });
  }
}

const UNVERIFIED_CERTIFICATE_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

const isUnverifiedCertificate = (error: unknown) => {
  const code = (error as { cause?: { code?: unknown } } | undefined)?.cause?.code;
  return typeof code === 'string' && UNVERIFIED_CERTIFICATE_CODES.has(code);
};

const S3_REGION_ERRORS = new Set([
  'AuthorizationHeaderMalformed',
  'PermanentRedirect',
  'IllegalLocationConstraintException',
]);

export const explainS3Error = (error: unknown) => {
  if (error instanceof S3RequestError) {
    if (error.status === 404 || error.code === 'NoSuchBucket') {
      return 'That bucket does not exist. Check the bucket name.';
    }
    if (error.code && S3_REGION_ERRORS.has(error.code)) {
      return 'The bucket is in a different region. Check the region.';
    }
    if (error.status === 401 || error.status === 403) {
      return 'Those keys were not accepted. Check the access key ID and secret access key.';
    }
    return `The storage returned an error (HTTP ${error.status}).`;
  }
  if (isUnverifiedCertificate(error)) {
    return "The storage's certificate could not be verified. If it is self-signed, turn on Don't verify the certificate.";
  }
  if (error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError')) {
    return 'Could not reach that endpoint. Check the address.';
  }
  return error instanceof Error ? error.message : String(error);
};
