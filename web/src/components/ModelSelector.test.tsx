import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ModelSelector } from './ModelSelector';
import type { ModelInfo } from '../lib/api';

const makeModel = (id: string, label: string): ModelInfo => ({
  id,
  label,
  adapter: 'openai_images',
  enabled: true,
});

describe('ModelSelector', () => {
  it('renders a select with one option per model', () => {
    const models = [makeModel('gpt-image-2', 'GPT Image 2'), makeModel('gemini-3-pro-image', 'Gemini Nano Banana')];

    render(<ModelSelector models={models} value="gpt-image-2" onChange={vi.fn()} />);

    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveTextContent('GPT Image 2');
    expect(options[1]).toHaveTextContent('Gemini Nano Banana');
  });

  it('emits onChange(modelId) when selection changes', () => {
    const onChange = vi.fn();
    const models = [makeModel('gpt-image-2', 'GPT Image 2'), makeModel('gemini-3-pro-image', 'Gemini Nano Banana')];

    render(<ModelSelector models={models} value="gpt-image-2" onChange={onChange} />);

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'gemini-3-pro-image' } });

    expect(onChange).toHaveBeenCalledWith('gemini-3-pro-image');
  });

  it('disables the select when the models list is empty', () => {
    render(<ModelSelector models={[]} value="" onChange={vi.fn()} />);

    expect(screen.getByRole('combobox')).toBeDisabled();
  });

  it('disables the select when disabled prop is true', () => {
    const models = [makeModel('gpt-image-2', 'GPT Image 2')];

    render(<ModelSelector models={models} value="gpt-image-2" onChange={vi.fn()} disabled />);

    expect(screen.getByRole('combobox')).toBeDisabled();
  });

  it('reflects the controlled value', () => {
    const models = [makeModel('gpt-image-2', 'GPT Image 2'), makeModel('gemini-3-pro-image', 'Gemini Nano Banana')];

    render(<ModelSelector models={models} value="gemini-3-pro-image" onChange={vi.fn()} />);

    expect(screen.getByRole('combobox')).toHaveValue('gemini-3-pro-image');
  });
});
