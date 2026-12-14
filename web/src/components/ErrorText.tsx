import { useId, useRef, type ToggleEvent } from 'react';
import type { Failure } from '../lib/api';

const DETAIL_TITLE = { zh: '查看上游错误详情', en: 'Show upstream error details' };
const GAP = 8;

interface ErrorTextProps {
  error: string | Failure;
  lang?: 'zh' | 'en';
}

// 失败原因；带上游错误原文时，原因后面多一个图标，点击弹出原文。
export function ErrorText({ error, lang = 'zh' }: ErrorTextProps) {
  if (typeof error === 'string') return error;
  return (
    <>
      {error.message}
      {error.detail && <ErrorDetail detail={error.detail} title={DETAIL_TITLE[lang]} />}
    </>
  );
}

// 用原生 popover：显示在顶层，不会被定高面板、滚动容器或画布缩放裁掉；Esc 与点外面关闭由浏览器处理。
function ErrorDetail({ detail, title }: { detail: string; title: string }) {
  const panelId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);

  // 打开前贴着图标定位：默认在下方，下方放不下且上方更宽敞时放上方；左右不超出窗口。
  const place = (event: ToggleEvent<HTMLDivElement>) => {
    if (event.newState !== 'open' || !buttonRef.current) return;
    const icon = buttonRef.current.getBoundingClientRect();
    const panel = event.currentTarget.style;
    const width = Math.min(480, window.innerWidth - GAP * 2);
    const below = window.innerHeight - icon.bottom - GAP * 2;
    const above = icon.top - GAP * 2;
    const onTop = below < 200 && above > below;
    panel.width = `${width}px`;
    panel.maxHeight = `${Math.min(320, onTop ? above : below)}px`;
    panel.left = `${Math.max(GAP, Math.min(icon.left, window.innerWidth - width - GAP))}px`;
    panel.top = onTop ? 'auto' : `${icon.bottom + GAP}px`;
    panel.bottom = onTop ? `${window.innerHeight - icon.top + GAP}px` : 'auto';
  };

  // nodrag / nopan / nowheel：在画布节点里点图标、选中文字、滚动详情时，不拖动节点也不缩放画布。
  return (
    <span className="nodrag nopan nowheel">
      <button
        ref={buttonRef}
        type="button"
        data-testid="error-detail-button"
        popoverTarget={panelId}
        title={title}
        aria-label={title}
        className="ml-1 inline-flex size-(--joy-control-sm) cursor-pointer items-center justify-center rounded-md align-middle text-joy-err-text transition-colors hover:bg-joy-hover"
      >
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="m11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z" />
        </svg>
      </button>
      <div
        id={panelId}
        popover="auto"
        data-testid="error-detail"
        onBeforeToggle={place}
        className="inset-auto cursor-auto overflow-y-auto rounded-lg bg-joy-surface p-3 text-left font-mono text-xs whitespace-pre-wrap wrap-anywhere text-joy-fg shadow-(--joy-shadow-popover) select-text"
      >
        {detail}
      </div>
    </span>
  );
}
