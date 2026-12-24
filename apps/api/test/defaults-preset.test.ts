import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { copyDefaultSkillDirectories, loadDefaultPresets } from '../src/defaults-preset.js';

describe('defaults preset loading and skill directory hydration', () => {
  let tempDir: string | null = null;

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it('loads bundled agents and skills preserving enabled states', async () => {
    const presets = await loadDefaultPresets();
    expect(presets.agentsFile).not.toBeNull();
    expect(presets.skillsFile).not.toBeNull();

    const agents = presets.agentsFile!.agents;
    const skills = presets.skillsFile!.skills;

    expect(presets.agentsFile!.mainAgentId).toBe('sfl-agent-core-operator');
    expect(agents.length).toBeGreaterThanOrEqual(12);
    expect(agents.some((item) => item.id === 'sfl-agent-core-operator' && item.enabled)).toBe(true);

    expect(skills.length).toBeGreaterThanOrEqual(66);
    expect(skills.some((item) => item.enabled)).toBe(true);
    expect(skills.some((item) => !item.enabled)).toBe(true);
    expect(skills.some((item) => item.id === 'sfl-skill-code-audit')).toBe(true);
  });

  it('copies missing default skill directories without overwriting existing user edits', async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'secdeck-defaults-test-'));
    const presets = await loadDefaultPresets();
    const dirs = presets.skillsFile!.skills
      .map((item) => item.config.directory)
      .filter((dir): dir is string => Boolean(dir));

    const copiedFirst = await copyDefaultSkillDirectories(tempDir, dirs);
    expect(copiedFirst).toBe(dirs.length);

    const codeAuditSkillMd = path.join(tempDir, 'skills', 'code-audit', 'SKILL.md');
    const originalContent = await readFile(codeAuditSkillMd, 'utf8');
    expect(originalContent.length).toBeGreaterThan(20);

    await writeFile(codeAuditSkillMd, '# User Custom Edit\n', 'utf8');
    const copiedSecond = await copyDefaultSkillDirectories(tempDir, dirs);
    expect(copiedSecond).toBe(0);
    expect(await readFile(codeAuditSkillMd, 'utf8')).toBe('# User Custom Edit\n');
  });
});
