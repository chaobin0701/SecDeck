import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createDatabase } from '../packages/database/src/index.js';
import { readConfig, rootDirectory } from '../packages/shared/src/config.js';
import { prepareLiteResources, importLiteResources } from '../apps/api/src/resource-import.js';
import { initializeSkillDirectories } from '../apps/api/src/skill-files.js';

const { values } = parseArgs({ options: {
  source: { type: 'string', default: path.join(rootDirectory, 'output/import-sources/sentinel-forge-lite') },
  'dry-run': { type: 'boolean', default: false },
} });
const directory = path.resolve(values.source);
const execute = promisify(execFile);
const remote = (await execute('git', ['-C', directory, 'remote', 'get-url', 'origin'])).stdout.trim();
if (!/^(?:https:\/\/github\.com\/|git@github\.com:)chaobin0701\/sentinel-forge-lite(?:\.git)?$/.test(remote))
  throw new Error('Expected source repository chaobin0701/sentinel-forge-lite');
const commit = (await execute('git', ['-C', directory, 'rev-parse', 'HEAD'])).stdout.trim();
const seed = await readFile(path.join(directory, 'data/seed.json'));
const prepared = prepareLiteResources(JSON.parse(seed.toString('utf8')), {
  repository: 'https://github.com/chaobin0701/sentinel-forge-lite',
  commit,
  seedSha256: createHash('sha256').update(seed).digest('hex'),
});
const inventory = {
  source: prepared.source,
  skills: prepared.entries.filter(({ record }) => record.kind === 'skills').length,
  agents: prepared.entries.filter(({ record }) => record.kind === 'agents').length,
  enabledSkills: prepared.entries.filter(({ record }) => record.kind === 'skills' && record.enabled).length,
  missingLinkedSkills: [...new Set(prepared.entries.flatMap((entry) => entry.missingSkills))].sort(),
};
if (values['dry-run']) {
  console.log(JSON.stringify({ dryRun: true, ...inventory }, null, 2));
} else {
  const config = readConfig();
  const archiveDirectory = path.join(config.dataDirectory, 'resource-imports');
  await mkdir(archiveDirectory, { recursive: true });
  // Keep the exact source snapshot independently of the temporary Git checkout.
  await writeFile(path.join(archiveDirectory, `${prepared.source.seedSha256}.json`), seed, { mode: 0o600 });
  const { db, pool } = createDatabase(config.DATABASE_URL);
  try {
    const result = await importLiteResources(db, prepared);
    await initializeSkillDirectories(db, config.dataDirectory);
    const reportDirectory = path.join(rootDirectory, 'output/resource-imports');
    await mkdir(reportDirectory, { recursive: true });
    const reportFile = path.join(reportDirectory, `sentinel-forge-lite-${Date.now()}.json`);
    await writeFile(reportFile, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
    console.log(JSON.stringify({ ...inventory, created: result.created.length,
      skipped: result.skipped.length, mainAgentId: result.mainAgentId, reportFile }, null, 2));
  } finally {
    await pool.end();
  }
}
