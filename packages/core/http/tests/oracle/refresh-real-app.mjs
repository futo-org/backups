/**
 * Replays the requests of the fixture against running TypeScript servers and records what they answer now.
 * The requests expect a session with the access token `tok`; the last one ends it.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { exchange, withoutDate } from './exchange.mjs';

const ports = {
  api: process.env.YUCCA_API_PORT,
  admin: process.env.YUCCA_ADMIN_API_PORT,
  worker: process.env.YUCCA_METRICS_WORKER_PORT,
};
const fixture = process.argv[2] ?? join(import.meta.dirname, '../fixtures/real-app.jsonl.gz');
const lines = [];
for (const line of gunzipSync(readFileSync(fixture)).toString().split('\n')) {
  const recorded = JSON.parse(line);
  const { response, closed } = await exchange(ports[recorded.app], recorded);
  lines.push(JSON.stringify({ ...recorded, response: withoutDate(response), closed }));
}
writeFileSync(fixture, gzipSync(lines.join('\n'), { level: 9 }));
console.log(`${lines.length} exchanges`);
