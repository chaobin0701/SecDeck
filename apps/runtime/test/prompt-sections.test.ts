import { describe, expect, it } from 'vitest';
import { runtimePromptSections } from '../src/prompt-sections.js';

describe('runtimePromptSections', () => {
  it('uses ordered sections while leaving reserved instructions to Pi', () => {
    expect(
      runtimePromptSections({
        context: 'legacy context',
        instructions: 'legacy instructions',
        promptSections: [
          { key: 'platform', content: 'platform', tagged: true },
          { key: 'project', content: 'project', tagged: true },
          { key: 'instructions', content: 'agent', tagged: true },
        ],
      }),
    ).toEqual([
      { key: 'platform', content: 'platform', tagged: true },
      { key: 'project', content: 'project', tagged: true },
    ]);
  });

  it('wraps legacy instructions and context when no sections exist', () => {
    expect(
      runtimePromptSections({
        context: 'legacy context',
        instructions: 'legacy instructions',
        promptSections: [],
      }),
    ).toEqual([
      {
        key: 'legacy_instructions',
        content: 'legacy instructions',
        tagged: true,
      },
      {
        key: 'legacy_context',
        content: 'legacy context',
        tagged: true,
      },
    ]);
  });
});
