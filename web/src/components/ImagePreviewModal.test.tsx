import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ImagePreviewModal } from './ImagePreviewModal';
import type { Image } from '../lib/api';

const makeImage = (id: string): Image => ({
  id,
  origin: 'generated',
  file_path: `images/${id}.png`,
  created_at: '2026-01-01T00:00:00Z',
});

function loadPreview(width: number, height: number) {
  const img = screen.getByTestId('preview-image');
  Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: height, configurable: true });
  fireEvent.load(img);
}

describe('ImagePreviewModal', () => {
  it('keeps the loaded size across parent re-renders and resets it for a new image', () => {
    const first = makeImage('img-1');
    const { rerender } = render(<ImagePreviewModal image={first} onClose={() => {}} />);

    loadPreview(1024, 768);
    expect(screen.getByText('尺寸：1024 × 768')).toBeInTheDocument();
    expect(screen.getByText('比例：4:3')).toBeInTheDocument();

    // Parent re-render: same image, new inline onClose.
    rerender(<ImagePreviewModal image={first} onClose={() => {}} />);
    expect(screen.getByText('尺寸：1024 × 768')).toBeInTheDocument();

    rerender(<ImagePreviewModal image={makeImage('img-2')} onClose={() => {}} />);
    expect(screen.getByText('尺寸：--')).toBeInTheDocument();
    expect(screen.getByText('比例：--')).toBeInTheDocument();
  });
});
