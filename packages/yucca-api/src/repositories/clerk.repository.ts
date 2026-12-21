import { setTimeout as sleep } from 'node:timers/promises';
import { ClerkPasswordInput, ClerkUserInput, ClerkUserRef, ClerkUserStore } from 'src/utils/clerkImport.js';
import { z } from 'zod';

const PAGE_SIZE = 500;
const MAX_ATTEMPTS = 5;

const userSchema = z.object({ id: z.string(), external_id: z.string().nullable() });

// api.clerk.com sits behind Cloudflare, which rejects some default client user agents (error 1010).
const USER_AGENT = 'futo-backups';

export class ClerkRepository implements ClerkUserStore {
  constructor(
    private readonly secretKey?: string,
    private readonly baseUrl = 'https://api.clerk.com/v1',
  ) {}

  isConfigured(): boolean {
    return !!this.secretKey;
  }

  async listUsers(): Promise<ClerkUserRef[]> {
    const users: ClerkUserRef[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = z.array(userSchema).parse(await this.request('GET', `/users?limit=${PAGE_SIZE}&offset=${offset}`));
      users.push(...page.map(({ id, external_id }) => ({ id, externalId: external_id })));
      if (page.length < PAGE_SIZE) {
        return users;
      }
    }
  }

  async createUser(input: ClerkUserInput): Promise<{ id: string }> {
    return userSchema.parse(await this.request('POST', '/users', input));
  }

  async updatePassword(clerkId: string, input: ClerkPasswordInput): Promise<void> {
    userSchema.parse(await this.request('PATCH', `/users/${encodeURIComponent(clerkId)}`, input));
  }

  async deleteUser(clerkId: string): Promise<void> {
    const path = `/users/${encodeURIComponent(clerkId)}`;
    const response = await this.send('DELETE', path);
    if (response.status === 404) {
      return;
    }
    await parse(response, 'DELETE', path);
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    return parse(await this.send(method, path, body), method, path);
  }

  private async send(method: string, path: string, body?: unknown): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
          'Content-Type': 'application/json',
          'User-Agent': USER_AGENT,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

      if (response.status === 429 && attempt < MAX_ATTEMPTS) {
        const retryAfterSeconds = Number(response.headers.get('retry-after')) || attempt;
        await sleep(retryAfterSeconds * 1000);
        continue;
      }

      return response;
    }
  }
}

const parse = async (response: Response, method: string, path: string): Promise<unknown> => {
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Clerk ${method} ${path.split('?')[0]} failed with ${response.status}: ${text}`);
  }

  return JSON.parse(text) as unknown;
};
