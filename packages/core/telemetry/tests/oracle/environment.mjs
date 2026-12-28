import { commonDirectory } from './values.mjs';

try {
  const { otelEnv } = await import(`${commonDirectory}dist/otel/env.js`);
  await import(`${commonDirectory}dist/otel/index.js`);
  console.log(JSON.stringify({ env: otelEnv }));
} catch (error) {
  console.log(JSON.stringify({ error: `${error.name}: ${error.message}` }));
}
process.exit(0);
