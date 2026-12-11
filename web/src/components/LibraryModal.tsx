import React from 'react';
import type { Image } from '../lib/api';
import { imageUrl } from '../lib/imageUrl';
import { primaryButtonClass, quietButtonClass } from '../lib/buttonStyles';
import { NativeSelect } from './NativeSelect';
import { FIELD_INPUT_CLASS } from './ParamPanel';

export interface Filters {
  query: string;
  date: 'today' | 'yesterday' | 'older' | 'all';
  type: 'all' | 'txt2img' | 'img2img';
}

export interface LibraryModalProps {
  open: boolean;
  title?: string;
  images: Image[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
  filters: {
    query: string;
    date: 'today' | 'yesterday' | 'older' | 'all';
    type: 'all' | 'txt2img' | 'img2img';
  };
  onChangeFilters: (next: Filters) => void;
  loading?: boolean;
  onLoadMore?: () => void;
  hasMore?: boolean;
}

export function LibraryModal({
  open,
  title = 'Library',
  images,
  selectedId,
  onSelect,
  onCancel,
  onConfirm,
  filters,
  onChangeFilters,
  loading = false,
  onLoadMore,
  hasMore = false,
}: LibraryModalProps) {
  const lastLoadTime = React.useRef(0);

  if (!open) return null;

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (loading || !hasMore || !onLoadMore) return;

    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
    if (scrollHeight - scrollTop - clientHeight < 200) {
      const now = Date.now();
      if (now - lastLoadTime.current > 500) {
        lastLoadTime.current = now;
        onLoadMore();
      }
    }
  };

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    onChangeFilters({ ...filters, query: e.target.value });
  };

  const handleDateChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    onChangeFilters({ ...filters, date: e.target.value as Filters['date'] });
  };

  const handleTypeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    onChangeFilters({ ...filters, type: e.target.value as Filters['type'] });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-joy-overlay p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-5xl h-[80vh] bg-joy-surface rounded-xl flex flex-col shadow-(--joy-shadow-dialog) overflow-hidden">
        <div className="h-(--joy-header) shrink-0 border-b border-joy-border px-4 flex items-center justify-between">
          <h2 className="text-(length:--joy-title) leading-(--joy-title-leading) font-semibold text-joy-fg">{title}</h2>
          <button
            onClick={onCancel}
            data-testid="library-close"
            className="inline-flex size-(--joy-control) items-center justify-center text-joy-muted hover:text-joy-fg hover:bg-joy-hover rounded-md transition-colors"
            aria-label="Close library"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>

        <div className="px-4 py-3 border-b border-joy-border flex flex-col sm:flex-row gap-2 bg-joy-bg-subtle">
          <div className="flex-1">
            <input
              type="text"
              value={filters.query}
              onChange={handleSearchChange}
              placeholder="Search prompts..."
              className={FIELD_INPUT_CLASS}
              data-testid="library-search"
            />
          </div>
          <div className="flex gap-2">
            <NativeSelect
              value={filters.date}
              onChange={handleDateChange}
              className="min-w-[120px]"
              data-testid="library-date"
            >
              <option value="all">All Dates</option>
              <option value="today">Today</option>
              <option value="yesterday">Yesterday</option>
              <option value="older">Older</option>
            </NativeSelect>
            <NativeSelect
              value={filters.type}
              onChange={handleTypeChange}
              className="min-w-[120px]"
              data-testid="library-type"
            >
              <option value="all">All Types</option>
              <option value="txt2img">Txt2Img</option>
              <option value="img2img">Img2Img</option>
            </NativeSelect>
          </div>
        </div>

        <div 
          className="flex-1 overflow-y-auto p-4 bg-joy-bg-subtle"
          data-testid="library-grid"
          onScroll={handleScroll}
        >
          {loading && images.length === 0 ? (
            <div className="flex items-center justify-center h-full text-joy-muted">
              <span className="animate-pulse">Loading library...</span>
            </div>
          ) : images.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1 h-full text-joy-muted">
              <p>No images found matching your filters.</p>
              <p className="text-xs">Try another search, date or type.</p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
                {images.map((img) => {
                  const isSelected = selectedId === img.id;
                  return (
                    <button
                      key={img.id}
                      onClick={() => onSelect(img.id)}
                      className={`
                        group relative aspect-square rounded-lg overflow-hidden border bg-joy-surface transition-colors
                        ${isSelected 
                          ? 'border-joy-fg ring-1 ring-joy-fg' 
                          : 'border-joy-border hover:border-joy-border-strong'
                        }
                      `}
                    >
                      <img
                        src={imageUrl(img)}
                        alt={`Generated ${img.created_at}`}
                        className="w-full h-full object-cover transition-transform duration-(--joy-duration) group-hover:scale-105"
                        loading="lazy"
                      />
                      <div className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity p-1.5 flex flex-col items-start justify-end">
                        <span className="max-w-full rounded-sm bg-joy-surface px-1.5 py-0.5 text-xs text-joy-fg-secondary truncate font-(family-name:--joy-font-mono)">
                          {img.width}x{img.height}
                        </span>
                      </div>
                      {isSelected && (
                        <div className="absolute top-2 right-2 bg-joy-accent text-joy-on-accent p-1 rounded-full">
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="20 6 9 17 4 12"></polyline>
                          </svg>
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
              {loading && (
                <div className="py-4 text-center text-joy-muted animate-pulse w-full">
                  Loading more...
                </div>
              )}
            </>
          )}
        </div>

        <div className="px-4 py-3 border-t border-joy-border flex justify-end gap-2">
          <button
            onClick={onCancel}
            data-testid="library-cancel"
            className={quietButtonClass}
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            disabled={!selectedId}
            data-testid="library-confirm"
            className={primaryButtonClass}
          >
            Confirm Selection
          </button>
        </div>
      </div>
    </div>
  );
}
