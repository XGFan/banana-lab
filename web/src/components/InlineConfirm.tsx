import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  dangerSolidButtonClass,
  secondaryButtonClass,
  smallDangerSolidButtonClass,
  smallSecondaryButtonClass,
} from '../lib/buttonStyles';

interface InlineConfirmProps {
  confirmLabel: string;
  // 确认按钮文案写短时（如窄卡片里只写「Delete」），用它给出完整的 title 与 aria-label。
  confirmTitle?: string;
  cancelLabel: string;
  onConfirm: () => void;
  // 点原按钮、进入确认时调用（比如清掉上一次的错误）。
  onStart?: () => void;
  // 原按钮的内容与样式；取消或 Esc 后焦点回到原按钮上。
  children: ReactNode;
  triggerClassName: string;
  triggerTitle?: string;
  triggerTestId?: string;
  // 请求进行中：原按钮禁用并标记 aria-busy。
  busy?: boolean;
  size?: 'default' | 'sm';
  // 原按钮所在的一侧：行尾右对齐用 'end'（取消在右），左对齐用 'start'（取消在左）。
  align?: 'start' | 'end';
  // 确认组的定位与宽度。
  className?: string;
  testId?: string;
}

// 原地两步确认：点原按钮后，原位置换成「确认…」（危险实心）+「取消」，两个按钮不换行。
// 「取消」落在原按钮的位置上，连点两下不会误删；焦点落在「取消」上，确认按钮不设默认焦点。
// 点取消或按 Esc 回到初始状态，焦点还给原按钮；焦点移到别处也回到初始状态。
// 两个按钮在 mousedown 时不抢焦点，鼠标点击时焦点留在「取消」上，不会被当成焦点移出。
export function InlineConfirm({
  confirmLabel,
  confirmTitle,
  cancelLabel,
  onConfirm,
  onStart,
  children,
  triggerClassName,
  triggerTitle,
  triggerTestId,
  busy = false,
  size = 'default',
  align = 'end',
  className = '',
  testId,
}: InlineConfirmProps) {
  const [confirming, setConfirming] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef(false);

  useEffect(() => {
    if (confirming) {
      cancelRef.current?.focus();
    } else if (returnFocusRef.current) {
      returnFocusRef.current = false;
      triggerRef.current?.focus();
    }
  }, [confirming]);

  if (!confirming) {
    return (
      <button
        ref={triggerRef}
        type="button"
        data-testid={triggerTestId}
        className={triggerClassName}
        title={triggerTitle}
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={(e) => {
          e.stopPropagation();
          onStart?.();
          setConfirming(true);
        }}
      >
        {children}
      </button>
    );
  }

  const cancel = () => {
    returnFocusRef.current = true;
    setConfirming(false);
  };

  const small = size === 'sm';

  const confirmButton = (
    <button
      type="button"
      data-testid={testId ? `${testId}-confirm` : undefined}
      className={small ? smallDangerSolidButtonClass : dangerSolidButtonClass}
      title={confirmTitle}
      aria-label={confirmTitle}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        setConfirming(false);
        onConfirm();
      }}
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
      onClick={cancel}
    >
      {cancelLabel}
    </button>
  );

  return (
    <div
      className={`flex items-center gap-1 ${className}`}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          cancel();
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setConfirming(false);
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
