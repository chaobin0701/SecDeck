import type {
  RuntimePromptSection,
  RuntimeRunInput,
} from '@sentinelforge/contracts';

type PromptSectionInput = Pick<
  RuntimeRunInput,
  'promptSections' | 'instructions' | 'context'
>;

export function runtimePromptSections(
  input: PromptSectionInput,
): RuntimePromptSection[] {
  if (input.promptSections.length > 0)
    return input.promptSections.filter((item) => item.key !== 'instructions');
  return [
    ...(input.instructions
      ? [
          {
            key: 'legacy_instructions',
            content: input.instructions,
            tagged: true,
          },
        ]
      : []),
    ...(input.context
      ? [
          {
            key: 'legacy_context',
            content: input.context,
            tagged: true,
          },
        ]
      : []),
  ];
}
