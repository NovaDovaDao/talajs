import type { Order } from '@talajs/contracts'
import { QrCode } from '@talajs/ui/components/qr-code'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { ReceiptSheet, TaxReceipt } from '../src/components/receipt'
import './setup.css'

/**
 * The two codes of a receipt with a tax document (openspec: customer-document-page). Titles start
 * with the scenario's identifier; the business and the numbers are made up.
 */

const PAGE = `https://pos.example.com/tala/v1/public/documents/${'0123456789abcdef'.repeat(2)}`
const LOOKUP =
  'https://admin.factura.gob.sv/consultaPublica?ambiente=00&codGen=0F8FAD5B-D9CB-469F-A165-70867728950E&fechaEmi=2027-01-01'

const order = (documentPage: Order['documentPage']) =>
  ({
    id: crypto.randomUUID(),
    number: '42',
    currency: 'USD',
    lines: [],
    discounts: [],
    payments: [],
    taxMinor: 0,
    totalMinor: 350,
    tipMinor: 0,
    documentPage,
    fiscal: {
      label: 'Comprobante de crédito fiscal',
      number: 'DTE-03-M001P001-000000000000042',
      externalId: '0F8FAD5B-D9CB-469F-A165-70867728950E',
      qrUrl: LOOKUP,
      receipt: [
        { label: 'Emisor', value: 'SOCIEDAD INVENTADA DE PRUEBA, S.A. DE C.V.' },
        { label: 'NIT del emisor', value: '06142803901121' },
        { label: 'Número de control', value: 'DTE-03-M001P001-000000000000042' },
        { label: 'Código de generación', value: '0F8FAD5B-D9CB-469F-A165-70867728950E' },
        { label: 'Sello de recepción', value: 'Pendiente' },
        { label: 'Modelo de facturación', value: 'Previo' },
        { label: 'Tipo de transmisión', value: 'Normal' },
        { label: 'Fecha y hora', value: '2027-01-01 10:30:00' },
      ],
    },
  }) as unknown as Order

let roots: Root[] = []
async function render(node: ReactNode, width?: number) {
  const host = document.createElement('div')
  if (width) host.style.width = `${width}px`
  document.body.appendChild(host)
  const root = createRoot(host)
  roots.push(root)
  await act(async () => root.render(node))
  return host
}
afterEach(async () => {
  await act(async () => {
    for (const root of roots) root.unmount()
  })
  roots = []
  document.body.replaceChildren()
})

const codes = () => [...document.querySelectorAll<HTMLElement>('[data-fiscal] [role="img"]')]
/** What a code contains: the same picture as a code made for that address alone. */
async function picture(value: string) {
  const host = await render(<QrCode value={value} />)
  return host.querySelector('svg')?.outerHTML
}
const svg = (code: HTMLElement | undefined) => code?.querySelector('svg')?.outerHTML

describe('the receipt shows the two codes apart', () => {
  it('R1 shows the page first and larger, then the lookup, each with its caption', async () => {
    await page.viewport(390, 844)
    await render(
      <ReceiptSheet
        order={order({ url: PAGE, language: 'es' })}
        changeMinor={0}
        onNext={() => {}}
      />,
    )
    const [first, second, ...more] = codes()
    expect(more).toEqual([])
    expect(svg(first)).toBe(await picture(PAGE))
    expect(svg(second)).toBe(await picture(LOOKUP))
    expect(first?.getAttribute('aria-label')).toBe(
      'Descarga tu documento (PDF y JSON) · Download your document (PDF and JSON)',
    )
    expect(second?.getAttribute('aria-label')).toBe(
      'Verifica en la autoridad tributaria · Check it with the tax authority',
    )
    expect(first?.getBoundingClientRect().width).toBe(160)
    expect(second?.getBoundingClientRect().width).toBe(112)

    // On paper the caption is above its code, in the document's language first.
    const block = document.querySelector<HTMLElement>('[data-fiscal]')
    const text = block?.textContent ?? ''
    const order_ = [
      'Descarga tu documento (PDF y JSON)',
      'Download your document (PDF and JSON)',
      'Escanea el código con tu teléfono.',
      'Scan the code with your phone.',
      'NIT del emisor',
      'Pendiente',
      'Verifica en la autoridad tributaria',
      'Check it with the tax authority',
    ].map((words) => text.indexOf(words))
    expect(order_).not.toContain(-1)
    expect(order_).toEqual([...order_].sort((a, b) => a - b))
    const spanish = [...(block?.querySelectorAll('[lang="es"]') ?? [])].map((e) => e.textContent)
    expect(spanish).toContain('Descarga tu documento (PDF y JSON)')
    expect(spanish).toContain('Verifica en la autoridad tributaria')
  })

  it('R1 says each caption once when the document is in English', async () => {
    await render(<TaxReceipt order={order({ url: PAGE, language: 'en-GB' })} />)
    expect(codes().map((c) => c.getAttribute('aria-label'))).toEqual([
      'Download your document (PDF and JSON)',
      'Check it with the tax authority',
    ])
  })

  it('R2 fits narrow paper, with the codes one below the other', async () => {
    const host = await render(<TaxReceipt order={order({ url: PAGE, language: 'es' })} />, 181)
    const box = host.getBoundingClientRect()
    expect(box.width).toBe(181)
    for (const element of host.querySelectorAll('*')) {
      const r = element.getBoundingClientRect()
      expect(r.left, element.outerHTML.slice(0, 80)).toBeGreaterThanOrEqual(box.left)
      expect(r.right, element.outerHTML.slice(0, 80)).toBeLessThanOrEqual(box.right)
      expect(element.scrollWidth).toBeLessThanOrEqual(Math.ceil(box.width))
    }
    const [first, second] = codes().map((c) => c.getBoundingClientRect()) as [DOMRect, DOMRect]
    expect(second.top - first.bottom).toBeGreaterThanOrEqual(24)
    expect(first.width).toBeGreaterThanOrEqual(144)
    expect(first.height).toBe(first.width)
    expect(second.width).toBeGreaterThanOrEqual(112)
    expect(first.width).toBeGreaterThan(second.width)
  })

  it("R3 shows only the authority's code without a page", async () => {
    await render(<TaxReceipt order={order(null)} />)
    const [only, ...more] = codes()
    expect(more).toEqual([])
    expect(svg(only)).toBe(await picture(LOOKUP))
    expect(only?.getAttribute('aria-label')).toBe('Check it with the tax authority')
    expect(document.body.textContent).not.toMatch(/PDF/)
  })

  it('shows nothing without a tax document', async () => {
    await render(<TaxReceipt order={{ ...order(null), fiscal: null }} />)
    expect(document.querySelector('[data-fiscal]')).toBe(null)
  })
})
