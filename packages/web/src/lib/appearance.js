export const THEMES = ['light', 'dark', 'system']
export const FONT_SIZE_KEYS = ['sm', 'md', 'lg', 'xl']
export const FONT_SIZES = { sm: 14, md: 16, lg: 18, xl: 20 }
export const NOTIFY_MODES = ['never', 'unfocused', 'always']
export const DEFAULT_THEME = 'system'
export const DEFAULT_FONT_SIZE = 'md'
export const DEFAULT_NOTIFY_MODE = 'always'
export const THEME_STORAGE_KEY = 'trellis-theme'
export const FONT_SIZE_STORAGE_KEY = 'trellis-font-size'
export const NOTIFY_MODE_STORAGE_KEY = 'trellis-notify-mode'

export function normalizeTheme(value) {
  return THEMES.includes(value) ? value : DEFAULT_THEME
}

export function normalizeFontSize(value) {
  return FONT_SIZE_KEYS.includes(value) ? value : DEFAULT_FONT_SIZE
}

export function normalizeNotifyMode(value) {
  return NOTIFY_MODES.includes(value) ? value : DEFAULT_NOTIFY_MODE
}

export function resolveTheme(theme, prefersDark) {
  const preference = normalizeTheme(theme)
  if (preference === 'system') return prefersDark ? 'dark' : 'light'
  return preference === 'dark' ? 'dark' : 'light'
}

export function fontPixels(size) {
  return FONT_SIZES[normalizeFontSize(size)]
}

export const DEFAULT_SHOW_TASK_COUNT_BADGES = true
export const TASK_COUNT_BADGES_STORAGE_KEY = 'trellis-show-task-count-badges'

export function normalizeShowTaskCountBadges(value) {
  if (value === false || value === 'false') return false
  return DEFAULT_SHOW_TASK_COUNT_BADGES
}
