import { readFileSync } from 'node:fs';
import { decode, nest } from './values.mjs';

const { calls } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
for (const { level, context, message, params } of calls) {
  const logger = context === undefined ? new nest.Logger() : new nest.Logger(context);
  logger[level](decode(message), ...(params ? [decode(params)] : []));
}
