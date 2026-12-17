import { AwsClient } from 'aws4fetch';

export const S3_DEFAULT_REGION = 'us-east-1';

export type S3Location = {
  endpoint: string;
  region: string;
  bucket: string;
  prefix?: string;
  accessKeyId: string;
  secretAccessKey: string;
};

export type S3ListPage = {
  keys: string[];
  prefixes: string[];
  truncated: boolean;
};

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

const xmlValues = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(String.raw`<${tag}>([\s\S]*?)</${tag}>`, 'g'))].map((match) => decodeXml(match[1]));

export const parseListObjects = (xml: string): S3ListPage => {
  const contents = xmlValues(xml, 'Contents');
  const commonPrefixes = xmlValues(xml, 'CommonPrefixes');
  return {
    keys: contents.flatMap((entry) => xmlValues(entry, 'Key')),
    prefixes: commonPrefixes.flatMap((entry) => xmlValues(entry, 'Prefix')),
    truncated: xmlValues(xml, 'IsTruncated')[0] === 'true',
  };
};

export const nextStartAfter = ({ keys, prefixes }: Pick<S3ListPage, 'keys' | 'prefixes'>, delimiter?: string) => {
  const last = [...keys, ...prefixes].toSorted().at(-1);
  if (last === undefined || !delimiter || !last.endsWith(delimiter)) {
    return last;
  }
  return last.slice(0, -1) + String.fromCodePoint(delimiter.codePointAt(0)! + 1);
};

export const normalizeS3Prefix = (prefix: string | undefined) => (prefix ?? '').replaceAll(/^\/+|\/+$/g, '');

export const normalizeS3Endpoint = (endpoint: string) => endpoint.trim().replace(/\/+$/, '');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export const assertS3Endpoint = (endpoint: string) => {
  if (!URL.canParse(endpoint)) {
    throw new Error(`${endpoint} is not a URL`);
  }
  const { protocol, hostname } = new URL(endpoint);
  if (protocol !== 'https:' && !(protocol === 'http:' && LOOPBACK_HOSTS.has(hostname))) {
    throw new Error('The S3 endpoint must use https');
  }
};

export const s3ObjectKey = (location: Pick<S3Location, 'prefix'>, ...parts: string[]) =>
  [normalizeS3Prefix(location.prefix), ...parts].filter((part) => part.length > 0).join('/');

export const s3DirectoryKey = (location: Pick<S3Location, 'prefix'>, ...parts: string[]) => {
  const key = s3ObjectKey(location, ...parts);
  return key ? `${key}/` : '';
};

export class S3Client {
  private readonly aws: AwsClient;
  private readonly endpoint: string;

  constructor(
    private readonly location: S3Location,
    private readonly fetcher: typeof fetch = fetch,
    private readonly pageSize?: number,
  ) {
    this.endpoint = normalizeS3Endpoint(location.endpoint);
    this.aws = new AwsClient({
      accessKeyId: location.accessKeyId,
      secretAccessKey: location.secretAccessKey,
      region: location.region || S3_DEFAULT_REGION,
      service: 's3',
    });
  }

  private url(key = '', query: Record<string, string | undefined> = {}) {
    const path = [this.location.bucket, ...key.split('/')].map((part) => encodeURIComponent(part)).join('/');
    const url = new URL(`${this.endpoint}/${path}`);
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) {
        url.searchParams.set(name, value);
      }
    }
    return url.toString();
  }

  private async send(method: string, url: string, body?: string) {
    const request = await this.aws.sign(url, { method, body });
    const response = await this.fetcher(request);
    if (!response.ok && response.status !== 404) {
      const text = await response.text();
      const code = xmlValues(text, 'Code')[0];
      const message = xmlValues(text, 'Message')[0];
      throw new S3RequestError(response.status, code, message ?? code ?? `S3 request failed with ${response.status}`);
    }
    return response;
  }

  async listPage(prefix: string, options: { delimiter?: string; startAfter?: string; maxKeys?: number } = {}) {
    const response = await this.send(
      'GET',
      this.url('', {
        'list-type': '2',
        prefix,
        delimiter: options.delimiter,
        'start-after': options.startAfter,
        'max-keys': options.maxKeys?.toString(),
      }),
    );
    if (response.status === 404) {
      throw new S3RequestError(404, 'NoSuchBucket', `Bucket ${this.location.bucket} does not exist`);
    }
    const page = parseListObjects(await response.text());
    return {
      keys: page.keys.filter((key) => key.startsWith(prefix)),
      prefixes: page.prefixes.filter((listed) => listed.startsWith(prefix) && listed !== prefix),
      next: page.truncated ? nextStartAfter(page, options.delimiter) : undefined,
    };
  }

  async *list(prefix: string, delimiter?: string) {
    let startAfter: string | undefined;
    for (;;) {
      const page = await this.listPage(prefix, { delimiter, startAfter, maxKeys: this.pageSize });
      yield page;
      if (page.next === undefined || page.next === startAfter) {
        return;
      }
      startAfter = page.next;
    }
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
    const response = await this.send('GET', this.url(key));
    return response.status === 404 ? undefined : await response.text();
  }

  async putText(key: string, body: string) {
    await this.send('PUT', this.url(key), body);
  }

  async delete(key: string) {
    await this.send('DELETE', this.url(key));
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

  async check() {
    await this.listPage(s3DirectoryKey(this.location), { maxKeys: 1 });
  }
}
