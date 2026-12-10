import type { ParamsSchema } from '../lib/api';

type SchemaProperty = {
  default?: unknown;
  [key: string]: unknown;
};

export function extractDefaults(schema: ParamsSchema): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  if (!schema.properties) return defaults;
  for (const [key, val] of Object.entries(schema.properties)) {
    const prop = val as SchemaProperty;
    if (prop.default !== undefined) {
      defaults[key] = prop.default;
    }
  }
  return defaults;
}
