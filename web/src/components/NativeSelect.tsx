import type { ComponentProps } from 'react';

// 原生 <select> 的 joy 外观：与输入框同高、同边框、同圆角、同背景，去掉浏览器箭头，右侧自绘 currentColor 箭头。
// className 作用在外层容器上（控制宽度等布局），其余属性传给 <select>。
export function NativeSelect({ className = '', ...props }: ComponentProps<'select'>) {
  return (
    <div className={`relative ${className}`}>
      <select
        className="h-(--joy-control) w-full min-w-0 cursor-pointer appearance-none rounded-md border border-joy-border-strong bg-joy-surface pr-7 pl-2 text-(length:--joy-input-font) text-joy-fg transition-colors focus-visible:border-joy-accent disabled:cursor-not-allowed disabled:opacity-45"
        {...props}
      />
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-2 size-4 -translate-y-1/2 text-joy-muted"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </div>
  );
}
