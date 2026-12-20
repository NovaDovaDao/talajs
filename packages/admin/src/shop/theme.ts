import type { ChannelTheme } from '@talajs/contracts'

/**
 * A channel's theme (set in the admin) as `--tala-channel-*` custom properties: defaults that the
 * page's own `--tala-*` properties override. Shared by the widget and the checkout pages.
 */
export function channelThemeVars(theme: ChannelTheme | null | undefined): Record<string, string> {
  const vars: Record<string, string> = {}
  if (!theme) return vars
  if (theme.accent) vars['--tala-channel-accent'] = theme.accent
  if (theme.accentText) vars['--tala-channel-accent-text'] = theme.accentText
  if (theme.surface) vars['--tala-channel-surface'] = theme.surface
  if (theme.text) vars['--tala-channel-text'] = theme.text
  if (theme.radius !== undefined) vars['--tala-channel-radius'] = `${theme.radius}px`
  return vars
}
