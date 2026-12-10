// Tests that PromptNode renders model-grouped result sections when
// results with distinct model_ids are passed.
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { PromptNode } from '../../components/prompt-tree/PromptNode';
import type { NodeProps } from '@xyflow/react';
import type { AppNode } from '../../components/prompt-tree/PromptNode';

// Minimal ReactFlow mock
vi.mock('@xyflow/react', () => ({
  Handle: () => null,
  Position: { Top: 'top', Bottom: 'bottom' },
}));

const baseNode = {
  id: 'node-1',
  mode: 'txt2img' as const,
  prompt: 'a cat',
  title: 'Test Node',
  pinned: false,
  last_used_at: '2024-01-01T00:00:00Z',
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2024-01-01T00:00:00Z',
};

const makeResult = (id: string, modelId: string) => ({
  id,
  node_id: 'node-1',
  asset_id: `asset-${id}`,
  model_id: modelId,
  status: 'active' as const,
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2024-01-01T00:00:00Z',
});

const models = [
  { id: 'gpt-image-2', label: 'GPT Image 2', adapter: 'openai_images', enabled: true },
  { id: 'gemini-3-pro-image', label: 'Gemini Nano Banana', adapter: 'gemini_chat_completions', enabled: true },
];

function renderNode(props: Partial<AppNode['data']> = {}) {
  const data: AppNode['data'] = {
    node: baseNode,
    isSelected: true,
    ...props,
  };

  // NodeProps minimal shape — only data is needed by the component
  const nodeProps = {
    id: 'node-1',
    data,
    type: 'promptNode',
    selected: true,
    isConnectable: true,
    zIndex: 0,
    xPos: 0,
    yPos: 0,
    dragging: false,
    targetPosition: undefined,
    sourcePosition: undefined,
  } as unknown as NodeProps<AppNode>;

  return render(
    <MemoryRouter>
      <PromptNode {...nodeProps} />
    </MemoryRouter>
  );
}

describe('PromptNode model grouping', () => {
  it('renders one section per distinct model_id', () => {
    const results = [
      makeResult('r1', 'gpt-image-2'),
      makeResult('r2', 'gpt-image-2'),
      makeResult('r3', 'gemini-3-pro-image'),
    ];

    renderNode({ results, models });

    expect(screen.getByTestId('model-groups')).toBeInTheDocument();
    expect(screen.getByTestId('model-group-gpt-image-2')).toBeInTheDocument();
    expect(screen.getByTestId('model-group-gemini-3-pro-image')).toBeInTheDocument();
  });

  it('uses model label from models list', () => {
    const results = [makeResult('r1', 'gpt-image-2')];
    renderNode({ results, models });

    expect(screen.getByText('GPT Image 2')).toBeInTheDocument();
  });

  it('shows correct result count per model group', () => {
    const results = [
      makeResult('r1', 'gpt-image-2'),
      makeResult('r2', 'gpt-image-2'),
      makeResult('r3', 'gemini-3-pro-image'),
    ];
    renderNode({ results, models });

    const gptGroup = screen.getByTestId('model-group-gpt-image-2');
    expect(gptGroup).toHaveTextContent('2 results');

    const geminiGroup = screen.getByTestId('model-group-gemini-3-pro-image');
    expect(geminiGroup).toHaveTextContent('1 result');
  });

  it('does not render model-groups section when no results provided', () => {
    renderNode({ results: undefined, models });

    expect(screen.queryByTestId('model-groups')).not.toBeInTheDocument();
  });

  it('falls back to model_id as label when models list does not include the model', () => {
    const results = [makeResult('r1', 'unknown-model-xyz')];
    renderNode({ results, models: [] });

    expect(screen.getByTestId('model-group-unknown-model-xyz')).toBeInTheDocument();
    expect(screen.getByText('unknown-model-xyz')).toBeInTheDocument();
  });
});
