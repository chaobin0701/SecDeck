import { Ajv, type ValidateFunction } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';

const ajvDraft7 = new Ajv({ strict: false, allErrors: true, addUsedSchema: false });
const ajv2020 = new Ajv2020({ strict: false, allErrors: true, addUsedSchema: false });

export function stripSchemaDialect<T extends Record<string, unknown>>(schema: T): T {
  if (!schema || typeof schema !== 'object' || !('$schema' in schema)) return schema;
  const { $schema: _ignored, ...rest } = schema;
  return rest as T;
}

export function compileJsonSchema(schema: Record<string, unknown>): ValidateFunction {
  const dialect = typeof schema.$schema === 'string' ? schema.$schema : '';
  if (dialect.includes('2020-12')) {
    return ajv2020.compile(schema);
  }
  if (!dialect || dialect.includes('draft-07')) {
    return ajvDraft7.compile(schema);
  }
  // Fallback for other or custom $schema URIs (e.g. draft-2019-09, draft-04)
  return ajv2020.compile(stripSchemaDialect(schema));
}
