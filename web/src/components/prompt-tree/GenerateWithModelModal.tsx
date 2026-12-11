import { useState, useEffect } from 'react';
import { getModels, fetchParamsSchema, type ModelInfo, type ParamsSchema } from '../../lib/api';
import { ModelSelector } from '../ModelSelector';
import { ParamPanel } from '../ParamPanel';
import { extractDefaults } from '../paramPanelUtils';
import { primaryButtonClass, quietButtonClass } from '../../lib/buttonStyles';

interface GenerateWithModelModalProps {
  nodeId: string;
  nodeMode: 'txt2img' | 'img2img';
  nodePrompt: string;
  onSubmit: (modelId: string, params: Record<string, unknown>) => Promise<void>;
  onClose: () => void;
}

export function GenerateWithModelModal({
  nodeId: _nodeId,
  nodeMode: _nodeMode,
  nodePrompt: _nodePrompt,
  onSubmit,
  onClose,
}: GenerateWithModelModalProps) {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [paramsSchema, setParamsSchema] = useState<ParamsSchema | null>(null);
  const [params, setParams] = useState<Record<string, unknown>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getModels().then((ms) => {
      setModels(ms);
      const first = ms.find((m) => m.enabled) ?? ms[0];
      if (first) {
        setSelectedModel(first.id);
        fetchParamsSchema(first.id)
          .then((schema) => {
            setParamsSchema(schema);
            setParams(extractDefaults(schema));
          })
          .catch(() => setParamsSchema(null));
      }
    }).catch(() => {});
  }, []);

  const handleModelChange = (next: string) => {
    setSelectedModel(next);
    setParamsSchema(null);
    fetchParamsSchema(next)
      .then((schema) => {
        setParamsSchema(schema);
        setParams(extractDefaults(schema));
      })
      .catch(() => {
        setParamsSchema(null);
        setParams({});
      });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedModel) return;
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(selectedModel, params);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Generation failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="generate-with-model-modal-overlay"
      className="fixed inset-0 z-50 flex items-center justify-center bg-joy-overlay"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-joy-surface rounded-xl shadow-(--joy-shadow-dialog) max-w-md w-full p-5 flex flex-col gap-4">
        <h3 className="text-(length:--joy-title) leading-(--joy-title-leading) font-semibold text-joy-fg">Generate with model</h3>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <ModelSelector
            models={models}
            value={selectedModel}
            onChange={handleModelChange}
            disabled={submitting}
          />

          <ParamPanel
            schema={paramsSchema}
            value={params}
            onChange={setParams}
            disabled={submitting}
          />

          {error && (
            <div className="text-joy-err-text bg-joy-err-soft border border-joy-err rounded-md px-3 py-2">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className={quietButtonClass}
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid="generate-with-model-submit"
              disabled={submitting || !selectedModel}
              className={primaryButtonClass}
            >
              {submitting ? 'Generating...' : 'Generate'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
