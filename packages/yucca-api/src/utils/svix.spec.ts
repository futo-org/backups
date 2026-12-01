import { verifySvixSignature } from 'src/utils/svix.js';

const vector = {
  secret: 'whsec_plJ3nmyCDGBKInavdOK15jsl',
  id: 'msg_loFOjxBNrRLzqYUf',
  timestamp: '1731705121',
  body: Buffer.from('{"event_type":"ping","data":{"success":true}}'),
  signature: 'v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=',
};
const at = Number(vector.timestamp) * 1000;
const headers = { id: vector.id, timestamp: vector.timestamp, signature: vector.signature };

describe(verifySvixSignature.name, () => {
  it('accepts the Svix reference vector', () => {
    expect(verifySvixSignature(headers, vector.body, vector.secret, at)).toBe(true);
  });

  it('accepts a matching signature among several', () => {
    const signature = `v1,bm9ldHU= ${vector.signature}`;
    expect(verifySvixSignature({ ...headers, signature }, vector.body, vector.secret, at)).toBe(true);
  });

  it('rejects a tampered body', () => {
    expect(verifySvixSignature(headers, Buffer.from('{}'), vector.secret, at)).toBe(false);
  });

  it('rejects a stale timestamp', () => {
    expect(verifySvixSignature(headers, vector.body, vector.secret, at + 10 * 60 * 1000)).toBe(false);
  });

  it('rejects missing headers or secret', () => {
    expect(verifySvixSignature({ ...headers, signature: undefined }, vector.body, vector.secret, at)).toBe(false);
    expect(verifySvixSignature(headers, vector.body, '', at)).toBe(false);
  });
});
