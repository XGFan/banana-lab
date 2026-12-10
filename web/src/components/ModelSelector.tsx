import type { ModelInfo } from '../lib/api';
import { FIELD_INPUT_CLASS } from './ParamPanel';

interface ModelSelectorProps {
  models: ModelInfo[];
  value: string;
  onChange: (modelId: string) => void;
  disabled?: boolean;
}

export function ModelSelector({ models, value, onChange, disabled }: ModelSelectorProps) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor="model-selector" className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        Model
      </label>
      <select
        id="model-selector"
        className={FIELD_INPUT_CLASS}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled || models.length === 0}
      >
        {models.length === 0 ? (
          <option value="">No models available</option>
        ) : (
          models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))
        )}
      </select>
    </div>
  );
}
