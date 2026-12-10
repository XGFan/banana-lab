import type { ParamsSchema } from '../lib/api';

type SchemaProperty = {
  default?: unknown;
  'x-visible-when'?: Record<string, unknown[]>;
  [key: string]: unknown;
};

function schemaProperties(schema: ParamsSchema): Record<string, SchemaProperty> {
  return (schema.properties ?? {}) as Record<string, SchemaProperty>;
}

// A property carrying "x-visible-when": {"output_format": ["jpeg", "webp"]} only
// applies while each listed field (or its schema default) holds one of the values.
export function isFieldVisible(schema: ParamsSchema, key: string, values: Record<string, unknown>): boolean {
  const properties = schemaProperties(schema);
  const rule = properties[key]?.['x-visible-when'];
  if (!rule) return true;
  return Object.entries(rule).every(([field, allowed]) => {
    const current = field in values ? values[field] : properties[field]?.default;
    return Array.isArray(allowed) && allowed.includes(current);
  });
}

// Makes params match what the panel shows: hidden fields are dropped and
// visible fields without a value take their schema default. Reroll merges
// params over the last stored ones, so a missing key would silently reuse an
// old value instead of the default on screen.
export function normalizeParams(schema: ParamsSchema, values: Record<string, unknown>): Record<string, unknown> {
  const properties = schemaProperties(schema);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    if (isFieldVisible(schema, key, values)) out[key] = value;
  }
  for (const [key, prop] of Object.entries(properties)) {
    if (!(key in out) && prop.default !== undefined && isFieldVisible(schema, key, values)) {
      out[key] = prop.default;
    }
  }
  return out;
}

export function extractDefaults(schema: ParamsSchema): Record<string, unknown> {
  return normalizeParams(schema, {});
}
