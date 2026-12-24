import { syncDefaultsFromDatabase } from '../apps/api/src/defaults-preset.js';

console.log(JSON.stringify(await syncDefaultsFromDatabase(), null, 2));
