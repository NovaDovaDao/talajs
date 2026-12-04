import { useMemo } from 'react'
import { renderSVG } from 'uqr'

/** A QR code for a URL, drawn as SVG (black on white so every camera reads it). */
export function QrCode({ value, size = 240 }: { value: string; size?: number }) {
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
      // uqr renders a self-contained SVG from the value; nothing user-controlled is interpreted.
      // biome-ignore lint/security/noDangerouslySetInnerHtml: generated SVG markup
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}
