import { useState, useEffect, useCallback } from 'react';
import { api, errorReason, type ArchiveResponse } from '../lib/api';
import { primaryButtonClass } from '../lib/buttonStyles';
import { FIELD_INPUT_CLASS } from '../components/ParamPanel';

export function ArchivePage() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [data, setData] = useState<ArchiveResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async (fromDate: string, toDate: string) => {
    if (fromDate && toDate && fromDate > toDate) {
      setError('开始时间不能晚于结束时间');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const result = await api.getArchive({
        from: fromDate ? new Date(fromDate).toISOString() : undefined,
        to: toDate ? new Date(toDate).toISOString() : undefined
      });
      setData(result);
    } catch (err) {
      setError(`加载失败：${errorReason(err)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData('', '');
  }, [loadData]);

  const handleApply = () => {
    loadData(from, to);
  };

  const isEmpty = data && data.txt2img.length === 0 && data.img2img.length === 0;

  return (
    <div className="py-6 mx-auto max-w-(--joy-page-max) px-(--joy-page-gutter)" data-testid="archive-page">
      <h1 className="text-(length:--joy-title-lg) leading-(--joy-title-lg-leading) font-semibold mb-6 text-joy-fg">全局归档库</h1>

      <div className="flex flex-wrap items-end gap-3 mb-8 bg-joy-bg-subtle p-4 rounded-lg border border-joy-border">
        <div className="flex-1 min-w-[200px]">
           <label htmlFor="from-date" className="block text-xs font-medium text-joy-muted mb-1">开始时间 (From)</label>
           <input
             id="from-date"
             type="datetime-local"
             className={FIELD_INPUT_CLASS}
             value={from}
             onChange={e => setFrom(e.target.value)}
             data-testid="archive-filter-from"
           />
        </div>
        <div className="flex-1 min-w-[200px]">
           <label htmlFor="to-date" className="block text-xs font-medium text-joy-muted mb-1">结束时间 (To)</label>
           <input
             id="to-date"
             type="datetime-local"
             className={FIELD_INPUT_CLASS}
             value={to}
             onChange={e => setTo(e.target.value)}
             data-testid="archive-filter-to"
           />
        </div>
        <button
          type="button"
          onClick={handleApply}
          className={primaryButtonClass}
          data-testid="archive-filter-apply"
        >
          筛选
        </button>
      </div>

      {error && (
        <div className="mb-6 px-3 py-2 bg-joy-err-soft border border-joy-err text-joy-err-text rounded-md">
          {error}
        </div>
      )}

      {loading && (
        <div className="text-center py-12">
          <p className="text-joy-muted">加载中...</p>
        </div>
      )}

      {!loading && isEmpty && (
        <div data-testid="archive-empty" className="flex flex-col gap-1 text-center py-20 rounded-lg border border-dashed border-joy-border-strong text-joy-muted">
          <p>暂无归档数据</p>
          <p className="text-xs">删除节点时选择 Archive，节点的结果会归档到这里</p>
        </div>
      )}

      {!loading && data && (
        <div className="space-y-10">
          <section data-testid="archive-group-txt2img">
            <h2 className="text-(length:--joy-title) leading-(--joy-title-leading) font-semibold mb-4 text-joy-fg flex items-center gap-2">
              Txt2Img 
              <span className="px-1.5 py-0.5 rounded-sm border border-joy-border-strong text-joy-muted text-xs font-medium tabular-nums">{data.txt2img.length}</span>
            </h2>
            {data.txt2img.length > 0 ? (
              <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {data.txt2img.map(item => (
                  <div key={item.id} className="group relative bg-joy-surface border border-joy-border rounded-lg overflow-hidden hover:border-joy-border-strong transition-colors">
                      <div className="aspect-square bg-joy-bg-subtle flex items-center justify-center text-joy-muted text-xs break-all p-2">
                        <span className="opacity-50 group-hover:opacity-100 transition-opacity">{item.asset.file_path}</span>
                      </div>
                      <div className="p-2 border-t border-joy-border">
                        <div className="text-xs text-joy-muted tabular-nums">{new Date(item.archived_at).toLocaleString()}</div>
                      </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-joy-muted">此分类下无数据</p>
            )}
          </section>

          <section data-testid="archive-group-img2img">
             <h2 className="text-(length:--joy-title) leading-(--joy-title-leading) font-semibold mb-4 text-joy-fg flex items-center gap-2">
              Img2Img
              <span className="px-1.5 py-0.5 rounded-sm border border-joy-border-strong text-joy-muted text-xs font-medium tabular-nums">{data.img2img.length}</span>
             </h2>
             {data.img2img.length > 0 ? (
              <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {data.img2img.map(item => (
                  <div key={item.id} className="group relative bg-joy-surface border border-joy-border rounded-lg overflow-hidden hover:border-joy-border-strong transition-colors">
                      <div className="aspect-square bg-joy-bg-subtle flex items-center justify-center text-joy-muted text-xs break-all p-2">
                         <span className="opacity-50 group-hover:opacity-100 transition-opacity">{item.asset.file_path}</span>
                      </div>
                      <div className="p-2 border-t border-joy-border">
                        <div className="text-xs text-joy-muted tabular-nums">{new Date(item.archived_at).toLocaleString()}</div>
                      </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-joy-muted">此分类下无数据</p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
