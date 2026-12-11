import { useEffect, useRef } from 'react';
import {
  dangerSolidButtonClass,
  secondaryButtonClass,
  smallDangerSolidButtonClass,
  smallSecondaryButtonClass,
} from '../lib/buttonStyles';

interface InlineConfirmProps {
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  size?: 'default' | 'sm';
  // 原按钮所在的一侧：行尾右对齐用 'end'（取消在右），左对齐用 'start'（取消在左）。
  align?: 'start' | 'end';
  className?: string;
  testId?: string;
}

// 原地两步确认：占住原按钮的位置，显示「确认…」（危险实心）+「取消」。
// 「取消」落在原按钮的位置上，连点两下不会误删；焦点落在「取消」上，确认按钮不设默认焦点；
// 按 Esc、点取消或焦点移出都回到初始状态。
// 两个按钮在 mousedown 时不抢焦点，鼠标点击时焦点留在「取消」上，不会被当成焦点移出。
export function InlineConfirm({
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  size = 'default',
  align = 'end',
  className = '',
  testId,
}: InlineConfirmProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  const small = size === 'sm';

  const confirmButton = (
    <button
      type="button"
      data-testid={testId ? `${testId}-confirm` : undefined}
      className={small ? smallDangerSolidButtonClass : dangerSolidButtonClass}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onConfirm}
    >
      {confirmLabel}
    </button>
  );
  const cancelButton = (
    <button
      ref={cancelRef}
      type="button"
      data-testid={testId ? `${testId}-cancel` : undefined}
      className={small ? smallSecondaryButtonClass : secondaryButtonClass}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onCancel}
    >
      {cancelLabel}
    </button>
  );

  return (
    <div
      className={`flex flex-wrap items-center gap-1 ${align === 'start' ? 'justify-start' : 'justify-end'} ${className}`}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onCancel();
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          onCancel();
        }
      }}
    >
      {align === 'start' ? (
        <>
          {cancelButton}
          {confirmButton}
        </>
      ) : (
        <>
          {confirmButton}
          {cancelButton}
        </>
      )}
    </div>
  );
}
