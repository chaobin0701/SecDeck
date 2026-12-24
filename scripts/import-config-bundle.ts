import { parseArgs } from 'node:util';
import { importConfigBundle } from '../apps/api/src/config-transfer.js';

const { values } = parseArgs({
  options: {
    bundle: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
  },
});
if (!values.bundle) throw new Error('Usage: pnpm config:import --bundle <path>');
console.log(
  JSON.stringify(
    await importConfigBundle(values.bundle, values['dry-run']),
    null,
    2,
  ),
);
