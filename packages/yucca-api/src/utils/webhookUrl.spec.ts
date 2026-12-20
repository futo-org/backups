import { isReservedAddress, webhookUrlProblem } from 'src/utils/webhookUrl.js';

describe(isReservedAddress.name, () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.20.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    '::',
    'fd00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:a9fe:a9fe',
    '64:ff9b::a00:1',
    '2002:a00:1::',
    'not-an-ip',
  ])('rejects %s', (address) => {
    expect(isReservedAddress(address)).toBe(true);
  });

  it.each(['1.1.1.1', '93.184.216.34', '2606:4700:4700::1111'])('accepts %s', (address) => {
    expect(isReservedAddress(address)).toBe(false);
  });
});

describe(webhookUrlProblem.name, () => {
  it('accepts a public https URL', () => {
    expect(webhookUrlProblem('https://hooks.example.com/backups?token=abc', false)).toBeNull();
  });

  it.each([
    ['http://hooks.example.com', 'The URL must use https'],
    ['ftp://hooks.example.com', 'The URL must use https'],
    ['https://user:pass@hooks.example.com', 'The URL must not contain credentials'],
    ['https://127.0.0.1/hook', 'The URL must not point to a private or reserved address'],
    ['https://[::1]/hook', 'The URL must not point to a private or reserved address'],
    ['https://169.254.169.254/latest', 'The URL must not point to a private or reserved address'],
    ['not a url', 'The URL is not valid'],
  ])('rejects %s', (url, problem) => {
    expect(webhookUrlProblem(url, false)).toBe(problem);
  });

  it('rejects overly long URLs', () => {
    expect(webhookUrlProblem(`https://example.com/${'a'.repeat(2048)}`, false)).toMatch(/at most/);
  });

  it('allows plain http and private addresses when private networks are allowed', () => {
    expect(webhookUrlProblem('http://127.0.0.1:8080/hook', true)).toBeNull();
    expect(webhookUrlProblem('ftp://127.0.0.1/hook', true)).toBe('The URL must use http or https');
  });
});
