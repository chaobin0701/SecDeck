import { type ValidateFunction } from 'ajv';
import { compileJsonSchema } from './json-schema.js';

const validators = new Map<string, ValidateFunction>();

export function assertToolOutput(
  tool: { structuredOutputSchema?: Record<string, unknown> },
  output: unknown,
): void {
  if (!tool.structuredOutputSchema) return;
  const key = JSON.stringify(tool.structuredOutputSchema);
  let validate = validators.get(key);
  if (!validate) {
    validate = compileJsonSchema(tool.structuredOutputSchema);
    if (validators.size >= 256) validators.clear();
    validators.set(key, validate);
  }
  if (!validate(output)) {
    const fields = validate.errors
      ?.map((error) => `${error.instancePath || '/'} ${error.keyword}`)
      .join(', ');
    throw new Error(`工具返回值不符合输出契约：${fields}`);
  }
}
