import type { ParamsSchema } from '../lib/api';
import { isFieldVisible, normalizeParams } from './paramPanelUtils';

// Hand-rolled param renderer that handles the schema shapes produced by the backend:
// enum → <select>, string → <input type="text">, integer → <input type="number">,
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

// Shared control styling so every field renders at the same height/look.
export const FIELD_INPUT_CLASS =
  'h-9 w-full rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-900 shadow-sm appearance-none focus:border-indigo-400 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed';

const FIELD_LABEL_CLASS = 'text-[11px] font-semibold uppercase tracking-wide text-slate-500';

const FIELD_HINT_CLASS = 'text-[11px] text-slate-400';

export function ParamPanel({ schema, value, onChange, onSubmit, submitLabel, disabled }: ParamPanelProps) {
  if (!schema) {
    return (
      <div className="grid grid-cols-2 gap-x-3 gap-y-3 animate-pulse" aria-label="Loading parameters">
        {[1, 2, 3].map((i) => (
          <div key={i} className="flex flex-col gap-1">
            <div className="h-3 w-20 rounded bg-slate-200" />
            <div className="h-9 w-full rounded bg-slate-100" />
          </div>
        ))}
      </div>
    );
  }

  const properties = (schema.properties ?? {}) as Record<string, SchemaProperty>;
  const keys = Object.keys(properties).filter((key) => isFieldVisible(schema, key, value));

  if (keys.length === 0) {
    return (
      <div className="flex items-center justify-center py-4 text-slate-400 text-sm">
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
              <select
                id={inputId}
                className={FIELD_INPUT_CLASS}
                value={String(current ?? '')}
                onChange={(e) => handleChange(key, e.target.value)}
                disabled={disabled}
              >
                {prop.enum.map((opt) => (
                  <option key={String(opt)} value={String(opt)}>
                    {String(opt)}
                  </option>
                ))}
              </select>
              {hint}
            </div>
          );
        }

        if (prop.type === 'boolean') {
          return (
            <div key={key} className={`flex items-center gap-2 ${colClass} h-9`}>
              <input
                id={inputId}
                type="checkbox"
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:opacity-50"
                checked={Boolean(current)}
                onChange={(e) => handleChange(key, e.target.checked)}
                disabled={disabled}
              />
              <label htmlFor={inputId} className="text-sm text-slate-700" title={prop.description}>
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
                {range && <span className="ml-1 font-normal normal-case text-slate-400">({range})</span>}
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
          className="col-span-2 mt-2 py-2 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium rounded-lg transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
          disabled={disabled}
        >
          {submitLabel ?? 'Submit'}
        </button>
      )}
    </form>
  );
}
