import type { ModelInfo } from '../lib/api';
import { FIELD_INPUT_CLASS } from './ParamPanel';

interface ModelSelectorProps {
  models: ModelInfo[];
  value: string;
  onChange: (modelId: string) => void;
  disabled?: boolean;
}

const PROVIDER_LABELS: Record<string, string> = {
  openai_images: 'OpenAI',
  gemini_chat_completions: 'Google Gemini',
};

// Groups models by provider (derived from the adapter), keeping config order
// within each group and ordering groups by first appearance.
function groupByProvider(models: ModelInfo[]): [string, ModelInfo[]][] {
  const groups = new Map<string, ModelInfo[]>();
  for (const model of models) {
    const provider = PROVIDER_LABELS[model.adapter] ?? 'Other';
    groups.set(provider, [...(groups.get(provider) ?? []), model]);
  }
  return [...groups.entries()];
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
          groupByProvider(models).map(([provider, items]) => (
            <optgroup key={provider} label={provider}>
              {items.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </optgroup>
          ))
        )}
      </select>
    </div>
  );
}
