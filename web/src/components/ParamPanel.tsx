import type { ParamsSchema } from '../lib/api';
import { isFieldVisible, normalizeParams } from './paramPanelUtils';
import { NativeSelect } from './NativeSelect';
import { primaryButtonClass } from '../lib/buttonStyles';

// Hand-rolled param renderer that handles the schema shapes produced by the backend:
// enum → <NativeSelect>, string → <input type="text">, integer → <input type="number">,
// boolean → <checkbox>, default values, additionalProperties:false.
// This avoids rjsf React 19 / Tailwind v4 integration friction while keeping full feature parity.

type SchemaProperty = {
  type?: string;
  enum?: unknown[];
  title?: string;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  description?: string;
};

interface ParamPanelProps {
  schema: ParamsSchema | null;
  value: Record<string, unknown>;
  onChange: (formData: Record<string, unknown>) => void;
  onSubmit?: (formData: Record<string, unknown>) => void;
  submitLabel?: string;
  disabled?: boolean;
}

// Shared control styling so every field renders at the same height/look (joy input: --joy-control tall).
export const FIELD_INPUT_CLASS =
  'h-(--joy-control) w-full min-w-0 rounded-md border border-joy-border-strong bg-joy-surface px-2 text-(length:--joy-input-font) text-joy-fg transition-colors placeholder:text-joy-faint focus-visible:border-joy-accent disabled:cursor-not-allowed disabled:opacity-45';

export const FIELD_LABEL_CLASS = 'text-xs font-semibold uppercase tracking-wide text-joy-muted';

const FIELD_HINT_CLASS = 'text-xs text-joy-muted';

export function ParamPanel({ schema, value, onChange, onSubmit, submitLabel, disabled }: ParamPanelProps) {
  if (!schema) {
    return (
      <div className="grid grid-cols-2 gap-x-3 gap-y-3 animate-pulse" aria-label="Loading parameters">
        {[1, 2, 3].map((i) => (
          <div key={i} className="flex flex-col gap-1">
            <div className="h-3 w-20 rounded-sm bg-joy-selected" />
            <div className="h-(--joy-control) w-full rounded-md bg-joy-hover" />
          </div>
        ))}
      </div>
    );
  }

  const properties = (schema.properties ?? {}) as Record<string, SchemaProperty>;
  const keys = Object.keys(properties).filter((key) => isFieldVisible(schema, key, value));

  if (keys.length === 0) {
    return (
      <div className="flex items-center justify-center py-4 text-joy-muted">
        No parameters for this model.
      </div>
    );
  }

  const handleChange = (key: string, rawValue: unknown) => {
    onChange(normalizeParams(schema, { ...value, [key]: rawValue }));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSubmit?.(value);
  };

  // Booleans and free-text strings span two columns to read better; everything
  // else (enum select, integer) fits cleanly side-by-side in a 2-col grid.
  const fullWidth = (prop: SchemaProperty) =>
    (!prop.enum || prop.enum.length === 0) && (prop.type === 'boolean' || prop.type === 'string');

  return (
    <form onSubmit={handleSubmit} className="grid grid-cols-2 gap-x-3 gap-y-3">
      {keys.map((key) => {
        const prop = properties[key];
        const label = prop.title ?? key;
        const current = key in value ? value[key] : prop.default;
        const inputId = `param-${key}`;
        const colClass = fullWidth(prop) ? 'col-span-2' : 'col-span-1';
        const hint = prop.description ? <p className={FIELD_HINT_CLASS}>{prop.description}</p> : null;

        if (prop.enum && prop.enum.length > 0) {
          return (
            <div key={key} className={`flex flex-col gap-1 ${colClass}`}>
              <label htmlFor={inputId} className={FIELD_LABEL_CLASS}>
                {label}
              </label>
              <NativeSelect
                id={inputId}
                value={String(current ?? '')}
                onChange={(e) => handleChange(key, e.target.value)}
                disabled={disabled}
              >
                {prop.enum.map((opt) => (
                  <option key={String(opt)} value={String(opt)}>
                    {String(opt)}
                  </option>
                ))}
              </NativeSelect>
              {hint}
            </div>
          );
        }

        if (prop.type === 'boolean') {
          return (
            <div key={key} className={`flex items-center gap-2 ${colClass} h-(--joy-control)`}>
              <input
                id={inputId}
                type="checkbox"
                className="accent-joy-accent disabled:opacity-45"
                checked={Boolean(current)}
                onChange={(e) => handleChange(key, e.target.checked)}
                disabled={disabled}
              />
              <label htmlFor={inputId} className="text-joy-fg" title={prop.description}>
                {label}
              </label>
            </div>
          );
        }

        if (prop.type === 'integer') {
          const range = prop.minimum !== undefined && prop.maximum !== undefined
            ? `${prop.minimum}–${prop.maximum}`
            : undefined;
          return (
            <div key={key} className={`flex flex-col gap-1 ${colClass}`}>
              <label htmlFor={inputId} className={FIELD_LABEL_CLASS} title={range}>
                {label}
                {range && <span className="ml-1 font-normal normal-case">({range})</span>}
              </label>
              <input
                id={inputId}
                type="number"
                className={FIELD_INPUT_CLASS}
                value={current !== undefined ? String(current) : ''}
                min={prop.minimum}
                max={prop.maximum}
                step={1}
                onChange={(e) => {
                  const n = parseInt(e.target.value, 10);
                  handleChange(key, isNaN(n) ? prop.default : n);
                }}
                disabled={disabled}
              />
              {hint}
            </div>
          );
        }

        // string (free text)
        return (
          <div key={key} className={`flex flex-col gap-1 ${colClass}`}>
            <label htmlFor={inputId} className={FIELD_LABEL_CLASS}>
              {label}
            </label>
            <input
              id={inputId}
              type="text"
              className={FIELD_INPUT_CLASS}
              value={String(current ?? '')}
              onChange={(e) => handleChange(key, e.target.value)}
              disabled={disabled}
            />
            {hint}
          </div>
        );
      })}

      {onSubmit && (
        <button
          type="submit"
          className={`col-span-2 mt-2 ${primaryButtonClass}`}
          disabled={disabled}
        >
          {submitLabel ?? 'Submit'}
        </button>
      )}
    </form>
  );
}
