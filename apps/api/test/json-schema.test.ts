import { describe, expect, it } from 'vitest';
import { compileJsonSchema, stripSchemaDialect } from '../src/tools/json-schema.js';
import { normalizeMcpTool } from '../src/tools/mcp.js';

describe('JSON Schema compatibility for MCP tools (Draft 2020-12 & Draft-07)', () => {
  it('compiles and validates Draft 2020-12 schemas emitted by @playwright/mcp', () => {
    const playwrightSchema = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The URL to navigate to' },
      },
      required: ['url'],
      additionalProperties: false,
    };

    const validate = compileJsonSchema(playwrightSchema);
    expect(validate({ url: 'https://example.com' })).toBe(true);
    expect(validate({})).toBe(false);
    expect(validate({ url: 123 })).toBe(false);
  });

  it('handles unknown or draft-2019-09 $schema URIs gracefully', () => {
    const schema = {
      $schema: 'https://json-schema.org/draft/2019-09/schema',
      type: 'object',
      properties: {
        selector: { type: 'string' },
      },
      required: ['selector'],
    };
    const validate = compileJsonSchema(schema);
    expect(validate({ selector: '#login' })).toBe(true);
    expect(validate({})).toBe(false);
  });

  it('strips $schema dialect when normalizing MCP tools', () => {
    const normalized = normalizeMcpTool({
      name: 'browser_navigate',
      description: 'Navigate to a URL',
      inputSchema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url'],
      },
    });
    expect('$schema' in (normalized.inputSchema as Record<string, unknown>)).toBe(false);
    expect(stripSchemaDialect({ $schema: 'x', type: 'object' })).toEqual({ type: 'object' });
  });
});
