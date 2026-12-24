import { describe, expect, it } from 'vitest';
import { computeDescendantStats } from '../src/command-guard.js';

describe('command-guard process tree accounting', () => {
  it('computes descendant count and total RSS MiB excluding root and unrelated processes', () => {
    const samplePs = [
      '  100    1   51200', // root runtime process (should not be counted)
      '  200  100  102400', // direct child shell: 100 MiB
      '  201  200  512000', // grandchild python: 500 MiB
      '  202  201  204800', // great-grandchild worker: 200 MiB
      '  999    1 1048576', // unrelated process: 1024 MiB (ignored)
    ].join('\n');

    const stats = computeDescendantStats(samplePs, 100);
    expect(stats.childCount).toBe(3);
    expect(stats.totalRssMb).toBe(800);
  });
});
