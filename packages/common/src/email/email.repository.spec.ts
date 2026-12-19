import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { EmailMessage, EmailRepository as EmailRepositoryType } from './email.repository.js';

// The repository reads its env when imported, so set it before loading it.
process.env.RESEND_API_URL = 'https://resend.test';
process.env.RESEND_API_KEY = 're_test';
process.env.RESEND_MIN_REQUEST_INTERVAL_MS = '0';
const { EmailRepository } = await import('./email.repository.js');

const message = (to: string): EmailMessage => ({
  to,
  subject: 'Your invite',
  htmlBody: '<p>hi</p>',
  textBody: 'hi',
  tag: 'invite',
});

const json = (status: number, body: unknown) => Response.json(body, { status });

describe('EmailRepository', () => {
  let logger: { warn: Mock; error: Mock };
  let sut: EmailRepositoryType;
  let fetchMock: Mock<typeof fetch>;

  beforeEach(() => {
    logger = { warn: vi.fn(), error: vi.fn() };
    sut = new EmailRepository(logger as never);
    fetchMock = vi.fn<typeof fetch>();
    globalThis.fetch = fetchMock;
  });

  const calls = () =>
    fetchMock.mock.calls.map(([url, init]) => ({
      url: `${url as URL}`,
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(init?.body as string) as unknown,
    }));

  describe('send', () => {
    it('posts one email to Resend with the bearer key', async () => {
      fetchMock.mockResolvedValue(json(200, { id: 'email-1' }));

      await sut.send(message('user@example.com'));

      expect(calls()).toEqual([
        {
          url: 'https://resend.test/emails',
          headers: expect.objectContaining({ Authorization: 'Bearer re_test' }),
          body: {
            from: 'FUTO Backups <noreply@backups.futo.cloud>',
            to: ['user@example.com'],
            subject: 'Your invite',
            html: '<p>hi</p>',
            text: 'hi',
            tags: [{ name: 'category', value: 'invite' }],
          },
        },
      ]);
    });

    it('retries a rate-limited request after the advertised delay', async () => {
      const calledAt: number[] = [];
      fetchMock.mockImplementation(() => {
        calledAt.push(Date.now());
        return Promise.resolve(
          calledAt.length === 1
            ? new Response('slow down', { status: 429, headers: { 'retry-after': '0.2' } })
            : json(200, { id: 'email-1' }),
        );
      });

      await sut.send(message('user@example.com'));

      expect(calledAt).toHaveLength(2);
      expect(calledAt[1]! - calledAt[0]!).toBeGreaterThanOrEqual(190);
      expect(logger.warn).toHaveBeenCalledTimes(1);
    });

    it('stops rate-limit retries when the caller cancels the send', async () => {
      const controller = new AbortController();
      fetchMock.mockResolvedValue(new Response('slow down', { status: 429, headers: { 'retry-after': '60' } }));
      logger.warn.mockImplementationOnce(() => controller.abort());

      await expect(sut.send(message('user@example.com'), { signal: controller.signal })).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
    });

    it('throws when Resend rejects the email', async () => {
      fetchMock.mockResolvedValue(json(422, { statusCode: 422, name: 'validation_error', message: 'bad to' }));

      await expect(sut.send(message('nope'))).rejects.toThrow('Resend /emails failed: 422');
    });
  });

  describe('sendBatch', () => {
    it('maps each queued email id back to its recipient', async () => {
      fetchMock.mockResolvedValue(json(200, { data: [{ id: 'email-1' }, { id: 'email-2' }] }));

      const results = await sut.sendBatch([message('a@example.com'), message('b@example.com')]);

      expect(calls()[0]?.url).toBe('https://resend.test/emails/batch');
      expect(results).toEqual([
        { to: 'a@example.com', errorCode: 0, message: 'email-1' },
        { to: 'b@example.com', errorCode: 0, message: 'email-2' },
      ]);
    });

    it('sends a distinct idempotency key per chunk', async () => {
      fetchMock.mockImplementation((_url, init) => {
        const body = JSON.parse(init?.body as string) as unknown[];
        return Promise.resolve(json(200, { data: body.map((_, i) => ({ id: `email-${i}` })) }));
      });

      await sut.sendBatch(
        Array.from({ length: 101 }, (_, i) => message(`user${i}@example.com`)),
        { idempotencyKey: 'campaign-1/batch-1' },
      );

      expect(calls().map(({ headers }) => headers['Idempotency-Key'])).toEqual([
        'campaign-1/batch-1/0',
        'campaign-1/batch-1/1',
      ]);
    });

    it('sends at most 100 emails per batch', async () => {
      fetchMock.mockImplementation((_url, init) => {
        const body = JSON.parse(init?.body as string) as unknown[];
        return Promise.resolve(json(200, { data: body.map((_, i) => ({ id: `email-${i}` })) }));
      });

      const results = await sut.sendBatch(Array.from({ length: 101 }, (_, i) => message(`user${i}@example.com`)));

      expect(calls().map(({ body }) => (body as unknown[]).length)).toEqual([100, 1]);
      expect(results).toHaveLength(101);
      expect(results.every((result) => result.errorCode === 0)).toBe(true);
    });

    it('keeps earlier chunks sent when a later chunk is rejected', async () => {
      fetchMock
        .mockResolvedValueOnce(json(200, { data: Array.from({ length: 100 }, (_, i) => ({ id: `email-${i}` })) }))
        .mockResolvedValueOnce(json(422, { statusCode: 422, name: 'validation_error', message: 'bad to' }));

      const results = await sut.sendBatch(Array.from({ length: 101 }, (_, i) => message(`user${i}@example.com`)));

      expect(results.slice(0, 100).every((result) => result.errorCode === 0)).toBe(true);
      expect(results[100]).toEqual(
        expect.objectContaining({ to: 'user100@example.com', errorCode: 422, message: expect.stringContaining('422') }),
      );
      expect(logger.error).toHaveBeenCalledTimes(1);
    });
  });
});
