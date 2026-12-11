// joy 按钮：默认 30px 高（--joy-control）、500 字重、6px 圆角；每个区块最多一个主按钮。
const buttonBase =
  'inline-flex h-(--joy-control) shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-3 font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-45';

export const primaryButtonClass = `${buttonBase} bg-joy-accent text-joy-on-accent hover:bg-joy-accent-hover`;

export const secondaryButtonClass = `${buttonBase} border border-joy-border-strong bg-joy-surface text-joy-fg hover:bg-joy-hover`;

export const quietButtonClass = `${buttonBase} text-joy-fg-secondary hover:bg-joy-hover hover:text-joy-fg`;

export const dangerButtonClass = `${buttonBase} border border-joy-err text-joy-err hover:border-joy-err-fill hover:bg-joy-err-fill hover:text-joy-on-err`;

// 危险实心：只用于两步确认里最终执行的按钮。
export const dangerSolidButtonClass = `${buttonBase} bg-joy-err-fill text-joy-on-err hover:opacity-90`;

// 小档 24px（--joy-control-sm）：卡片、行内的操作。
const smallButtonBase =
  'inline-flex h-(--joy-control-sm) shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md px-2 text-xs font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-45';

export const smallSecondaryButtonClass = `${smallButtonBase} border border-joy-border-strong bg-joy-surface text-joy-fg hover:bg-joy-hover`;

export const smallQuietButtonClass = `${smallButtonBase} text-joy-fg-secondary hover:bg-joy-hover hover:text-joy-fg`;

export const smallDangerSolidButtonClass = `${smallButtonBase} bg-joy-err-fill text-joy-on-err hover:opacity-90`;

// 页面主操作（生成）用大档 36px（--joy-control-lg）的主按钮。
export const generateButtonClass =
  'inline-flex h-(--joy-control-lg) cursor-pointer items-center justify-center gap-1.5 rounded-md bg-joy-accent px-4 text-md font-medium text-joy-on-accent transition-colors hover:bg-joy-accent-hover disabled:cursor-not-allowed disabled:opacity-45';
