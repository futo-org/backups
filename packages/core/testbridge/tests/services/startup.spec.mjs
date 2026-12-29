import { env } from '@oracle/env.ts';
import { DatabaseService as OriginalDatabase } from '@oracle/services/database.service.ts';
import { TopologyService as OriginalTopology } from '@oracle/services/topology.service.ts';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseService } from 'src/services/database.service.js';
import { TopologyService } from 'src/services/topology.service.js';
import { compareServices, sync } from '../../js/services.mjs';

const FAILURES = [
  new Error('unreachable'),
  new TypeError(''),
  Object.assign(new Error("ENOENT: no such file or directory, open './x'"), { code: 'ENOENT' }),
];
const TOPOLOGY = fs.readFileSync(path.join(import.meta.dirname, '../../../../yucca-api/topology.dev.json'), 'utf8');
const FILES = [TOPOLOGY, TOPOLOGY, '', '{', 'null', '[]', '{"a":1,}', '\uFEFF{}', '{"__proto__":{"a":1}}'];

compareServices({
  ...{ Original: OriginalTopology, Ported: TopologyService, env },
  rounds: 500,
  failures: FAILURES,
  scenario: ({ next, pick }) => ({
    settings: { TOPOLOGY_FILE: pick(['./topology.json', '', "it's {here}"]) },
    dependencies: {
      storage: { readFile: () => pick(FILES) },
      topology: {
        load: sync(() => {
          if (next() < 0.3) {
            throw pick(FAILURES);
          }
          return JSON.parse(TOPOLOGY);
        }),
      },
    },
    run: (sut) => sut.onModuleInit(),
  }),
  sees: [
    "Failed to read topology file './topology.json': unreachable",
    "Failed to read topology file 'it's {here}': ",
    "Invalid topology file './topology.json': Unexpected end of JSON input",
    "Invalid topology file '': ENOENT",
    'returned',
  ],
});

compareServices({
  ...{ Original: OriginalDatabase, Ported: DatabaseService, env },
  rounds: 200,
  failures: FAILURES,
  scenario: ({ pick }, { mock }) => {
    const repository = {
      runMigrations: () => undefined,
      withLock: pick([(lock, operation) => operation(), () => undefined, () => 'held']),
    };
    return { dependencies: { repository: mock('self', repository) }, run: (sut) => sut.onApplicationBootstrap() };
  },
  sees: ['unreachable', 'returned'],
});
