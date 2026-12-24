import { parseArgs } from 'node:util';
import { exportConfigBundle } from '../apps/api/src/config-transfer.js';

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
  },
});
console.log(JSON.stringify(await exportConfigBundle(values.out), null, 2));
