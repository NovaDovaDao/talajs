import { useMemo } from 'react'
import { renderSVG } from 'uqr'

/**
 * A QR code for a URL, drawn as SVG (black on white so every camera reads it). `size` is in pixels,
 * or any CSS length. With a `label`, screen readers say it instead of skipping the picture.
 */
export function QrCode({
  value,
  size = 240,
  label,
}: {
  value: string
  size?: number | string
  label?: string
}) {
  const svg = useMemo(
    () =>
      renderSVG(value, {
        ecc: 'M',
        border: 2,
        pixelSize: 1,
        whiteColor: '#fff',
        blackColor: '#000',
      }),
    [value],
  )
  return (
    <div
      className="mx-auto overflow-hidden rounded-md bg-white [&>svg]:h-full [&>svg]:w-full"
      style={{ width: size, height: size }}
      {...(label === undefined ? {} : { role: 'img', 'aria-label': label })}
      // uqr renders a self-contained SVG from the value; nothing user-controlled is interpreted.
      // biome-ignore lint/security/noDangerouslySetInnerHtml: generated SVG markup
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}
