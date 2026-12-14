import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { GenerateWithModelModal } from './GenerateWithModelModal';
import type { ModelSelector } from '../ModelSelector';
import type { ParamPanel } from '../ParamPanel';
import type { ParamsSchema } from '../../lib/api';

vi.mock('../../lib/api', async (importOriginal) => ({
  errorReason: (await importOriginal<typeof import('../../lib/api')>()).errorReason,
  upstreamDetail: (await importOriginal<typeof import('../../lib/api')>()).upstreamDetail,
  getModels: vi.fn().mockResolvedValue([
    { id: 'gpt-image-2', label: 'GPT Image 2', adapter: 'openai_images', enabled: true },
  ]),
  fetchParamsSchema: vi.fn().mockResolvedValue({
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    additionalProperties: false,
    properties: {
      quality: {
        type: 'string',
        enum: ['auto', 'high'],
        default: 'auto',
        title: 'Quality',
      },
    },
  }),
}));

vi.mock('../ModelSelector', () => ({
  ModelSelector: ({ models, value, onChange, disabled }: ComponentProps<typeof ModelSelector>) => (
    <select
      data-testid="model-selector"
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    >
      {models.map((m) => (
        <option key={m.id} value={m.id}>{m.label}</option>
      ))}
    </select>
  ),
}));

vi.mock('../ParamPanel', () => ({
  ParamPanel: ({ schema, value, onChange, disabled }: ComponentProps<typeof ParamPanel>) => (
    schema ? (
      <div data-testid="param-panel">
        <select
          data-testid="quality-select"
          value={String(value.quality ?? 'auto')}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, quality: e.target.value })}
        >
          <option value="auto">auto</option>
          <option value="high">high</option>
        </select>
      </div>
    ) : <div data-testid="param-panel-loading" aria-label="Loading parameters" />
  ),
}));

vi.mock('../paramPanelUtils', () => ({
  extractDefaults: (schema: ParamsSchema) => {
    const props = schema?.properties ?? {};
    return Object.fromEntries(
      Object.entries(props).map(([k, v]) => [k, (v as { default?: unknown }).default])
    );
  },
}));

describe('GenerateWithModelModal', () => {
  const defaultProps = {
    nodeId: 'node-1',
    nodeMode: 'txt2img' as const,
    nodePrompt: 'a cat',
    onSubmit: vi.fn(),
    onClose: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    defaultProps.onSubmit = vi.fn().mockResolvedValue(undefined);
    defaultProps.onClose = vi.fn();
  });

  it('renders the modal with model selector and param panel', async () => {
    render(<GenerateWithModelModal {...defaultProps} />);

    expect(screen.getByTestId('generate-with-model-modal-overlay')).toBeInTheDocument();
    expect(screen.getByText('Generate with model')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByTestId('model-selector')).toBeInTheDocument();
    });
  });

  it('calls api.generate with correct shape on submit', async () => {
    render(<GenerateWithModelModal {...defaultProps} />);

    // Wait for models and schema to load
    await waitFor(() => {
      expect(screen.getByTestId('model-selector')).toBeInTheDocument();
    });

    await waitFor(() => {
      expect(screen.getByTestId('param-panel')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('generate-with-model-submit'));

    await waitFor(() => {
      expect(defaultProps.onSubmit).toHaveBeenCalledWith(
        'gpt-image-2',
        expect.objectContaining({ quality: 'auto' })
      );
    });
  });

  it('calls onClose after successful submit', async () => {
    render(<GenerateWithModelModal {...defaultProps} />);

    await waitFor(() => expect(screen.getByTestId('param-panel')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('generate-with-model-submit'));

    await waitFor(() => {
      expect(defaultProps.onClose).toHaveBeenCalled();
    });
  });

  it('calls onClose when Cancel is clicked', async () => {
    render(<GenerateWithModelModal {...defaultProps} />);

    fireEvent.click(screen.getByText('Cancel'));

    expect(defaultProps.onClose).toHaveBeenCalled();
  });

  it('shows error message when onSubmit rejects', async () => {
    defaultProps.onSubmit = vi.fn().mockRejectedValue(Object.assign(new Error('服务器出错'), { status: 500, code: 'internal' }));

    render(<GenerateWithModelModal {...defaultProps} />);

    await waitFor(() => expect(screen.getByTestId('param-panel')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('generate-with-model-submit'));

    await waitFor(() => {
      expect(screen.getByText('Failed to generate: server error')).toBeInTheDocument();
    });
    // Modal stays open
    expect(screen.getByTestId('generate-with-model-modal-overlay')).toBeInTheDocument();
  });
});
