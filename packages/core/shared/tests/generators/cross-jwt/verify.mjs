import { generateKeyPairSync } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fromPackages } from '../support.mjs';

const { JwtRepository, generateHybridJwks } = await fromPackages('common/dist/jwt/index.js');
const directory = process.env.CROSS_JWT_DIRECTORY;
const minted = JSON.parse(readFileSync(join(directory, 'rust.json'), 'utf8'));
Date.now = () => minted.now;

const repository = new JwtRepository({ es256PrivateKey: minted.es256, hybridPrivateKey: minted.privateJwk, expiresIn: '1h' });
const options = { audience: 'web', subject: 'ann' };
for (const [, token, tampered] of minted.tokens) {
  const { iat, exp } = repository.verify(token, options);
  if (exp !== iat + 3600) {
    throw new Error(`Unexpected expiry in ${token}`);
  }
  try {
    repository.verify(tampered, options);
  } catch (error) {
    if (error.message === 'Invalid signature') {
      continue;
    }
    throw error;
  }
  throw new Error(`Accepted ${tampered}`);
}
console.log(`TypeScript verified ${minted.tokens.length} Rust tokens and rejected each one tampered`);

const es256 = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const { privateJwk } = generateHybridJwks();
const signers = [{ es256PrivateKey: es256 }, { hybridPrivateKey: privateJwk }].map((keys) => new JwtRepository({ ...keys, expiresIn: '1h' }));
const tokens = signers.flatMap((signer) =>
  Array.from({ length: 100 }, (_, index) => signer.sign({ index, text: 'é漢😀'.repeat(index) }, options)).map((token) => [token, signer.verify(token)]),
);
writeFileSync(join(directory, 'node.json'), JSON.stringify({ now: minted.now, es256, privateJwk, tokens }));
