import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ParamPanel } from './ParamPanel';
import { extractDefaults } from './paramPanelUtils';
import type { ParamsSchema } from '../lib/api';

const qualitySchema: ParamsSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  additionalProperties: false,
  properties: {
    quality: {
      type: 'string',
      enum: ['auto', 'low', 'medium', 'high'],
      default: 'auto',
      title: 'Quality',
    },
    n: {
      type: 'integer',
      minimum: 1,
      maximum: 4,
      default: 1,
      title: 'Number of images',
    },
    include_thoughts: {
      type: 'boolean',
      default: false,
      title: 'Include Thoughts',
    },
    user: {
      type: 'string',
      default: '',
      title: 'User tag',
    },
  },
};

describe('extractDefaults', () => {
  it('extracts default values from schema properties', () => {
    const defaults = extractDefaults(qualitySchema);
    expect(defaults).toEqual({ quality: 'auto', n: 1, include_thoughts: false, user: '' });
  });

  it('returns empty object for schema without properties', () => {
    const defaults = extractDefaults({ type: 'object' });
    expect(defaults).toEqual({});
  });
});

describe('ParamPanel', () => {
  it('renders skeleton when schema is null', () => {
    render(<ParamPanel schema={null} value={{}} onChange={vi.fn()} />);
    // Skeleton: aria-label on the container, no text content, 3 placeholder rows
    const skeleton = screen.getByLabelText(/loading parameters/i);
    expect(skeleton).toBeInTheDocument();
    expect(skeleton).toHaveClass('animate-pulse');
    // 3 label placeholders + 3 input placeholders = 6 divs inside
    const rows = skeleton.querySelectorAll('.flex.flex-col.gap-1');
    expect(rows).toHaveLength(3);
  });

  it('renders a select for enum property', () => {
    render(<ParamPanel schema={qualitySchema} value={{ quality: 'auto' }} onChange={vi.fn()} />);
    const select = screen.getByLabelText('Quality');
    expect(select).toBeInTheDocument();
    expect(select).toHaveValue('auto');
  });

  it('renders a number input for integer property', () => {
    render(<ParamPanel schema={qualitySchema} value={{ n: 1 }} onChange={vi.fn()} />);
    const input = screen.getByLabelText(/Number of images/i);
    expect(input).toHaveAttribute('type', 'number');
    expect(input).toHaveValue(1);
  });

  it('renders a checkbox for boolean property', () => {
    render(<ParamPanel schema={qualitySchema} value={{ include_thoughts: false }} onChange={vi.fn()} />);
    const checkbox = screen.getByRole('checkbox', { name: /include thoughts/i });
    expect(checkbox).toBeInTheDocument();
    expect(checkbox).not.toBeChecked();
  });

  it('renders a text input for string property', () => {
    render(<ParamPanel schema={qualitySchema} value={{ user: '' }} onChange={vi.fn()} />);
    const input = screen.getByLabelText('User tag');
    expect(input).toHaveAttribute('type', 'text');
  });

  it('calls onChange with updated formData on field edit', () => {
    const onChange = vi.fn();
    render(<ParamPanel schema={qualitySchema} value={{ quality: 'auto', n: 1 }} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText('Quality'), { target: { value: 'high' } });

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ quality: 'high' }));
  });

  it('calls onSubmit with formData when submit button clicked', () => {
    const onSubmit = vi.fn();
    render(
      <ParamPanel
        schema={qualitySchema}
        value={{ quality: 'high', n: 2 }}
        onChange={vi.fn()}
        onSubmit={onSubmit}
        submitLabel="Generate"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));

    expect(onSubmit).toHaveBeenCalledWith({ quality: 'high', n: 2 });
  });

  it('does not render submit button when onSubmit is omitted', () => {
    render(<ParamPanel schema={qualitySchema} value={{}} onChange={vi.fn()} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('uses schema defaults for fields not in value', () => {
    render(<ParamPanel schema={qualitySchema} value={{}} onChange={vi.fn()} />);
    // quality select should show the schema default 'auto'
    expect(screen.getByLabelText('Quality')).toHaveValue('auto');
  });
});
