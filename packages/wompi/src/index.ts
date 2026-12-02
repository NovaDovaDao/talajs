import {
  type ChargeResult,
  type PaymentAccountContext,
  type PaymentAdapter,
  PaymentUnavailableError,
} from '@talajs/api'
import {
  sameHex,
  type WompiClientOptions,
  type WompiCredentials,
  type WompiTransaction,
  wompiClient,
  wompiSignature,
} from './client.js'

export {
  WOMPI_API_URL,
  WOMPI_TOKEN_URL,
  type WompiCredentials,
  WompiError,
  wompiClient,
  wompiSignature,
} from './client.js'

export const WOMPI_PROVIDER = 'wompi'

/** Minutes a payment link stays open at the register. */
const EXPIRES_IN_MINUTES = 15

export interface WompiOptions extends WompiClientOptions {
  /**
   * Where Wompi reports payments: Tala's webhook route, e.g.
   * `${PUBLIC_ORIGIN}/tala/v1/webhooks/wompi`. Must be reachable from the internet.
   */
  webhookUrl: string
  /**
   * For trying Tala without a Wompi account: nothing is sent to Wompi, and the customer's page
   * offers Approve and Decline buttons. Never in production.
   */
  mock?: boolean
}

interface Config {
  appId?: string
  businessName?: string
  production?: boolean
  mock?: boolean
}

const config = (account: PaymentAccountContext) => account.config as Config

async function credentials(account: PaymentAccountContext): Promise<WompiCredentials> {
  const appId = config(account).appId
  const apiSecret = await account.secret()
  if (!appId || !apiSecret) throw new PaymentUnavailableError('Set up Wompi first')
  return { appId, apiSecret }
}

const dollars = (minor: number) => Math.round(minor) / 100

/** An approved transaction for exactly this amount (and a real one, once in production). */
function approved(
  transactions: WompiTransaction[],
  amountMinor: number,
  production: boolean,
): WompiTransaction | undefined {
  return transactions.find(
    (t) =>
      t.esAprobada &&
      (production ? t.esReal : true) &&
      Math.round(Number(t.monto) * 100) === amountMinor,
  )
}

/**
 * Wompi (El Salvador) as a Tala payment module: the register shows a QR code for a Wompi payment
 * link; the customer pays by card on Wompi's page; Wompi's webhook (or the register's polling)
 * settles it in Tala. Refunds are made in the Wompi panel and recorded in Tala.
 *
 * Each business enters its own App ID and API Secret under Payments; the secret is stored
 * encrypted.
 */
export function wompi(options: WompiOptions): PaymentAdapter {
  const client = (c: WompiCredentials) => wompiClient(c, options)
  const mock = options.mock === true

  const adapter: PaymentAdapter = {
    id: WOMPI_PROVIDER,
    label: mock ? 'Wompi (mock)' : 'Wompi',
    checkoutHint:
      'The customer scans this with their phone camera and pays by card on the Wompi page.',
    methods: ['CARD'],

    async setup(settings, current) {
      const appId =
        typeof settings.appId === 'string' && settings.appId.trim()
          ? settings.appId.trim()
          : current
            ? config(current).appId
            : undefined
      const newSecret =
        typeof settings.apiSecret === 'string' && settings.apiSecret.trim()
          ? settings.apiSecret.trim()
          : undefined
      const apiSecret = newSecret ?? (current ? await current.secret() : null)
      if (!appId || !apiSecret)
        throw new Error('Enter the App ID and API Secret from the Wompi panel')
      if (mock) {
        return {
          config: { appId, businessName: 'Mock business', production: false, mock: true },
          ...(newSecret ? { secret: newSecret } : {}),
          externalAccountId: `mock:${appId}`,
        }
      }
      const business = await client({ appId, apiSecret }).business()
      return {
        config: { appId, businessName: business.nombre, production: business.estaProductivo },
        ...(newSecret ? { secret: newSecret } : {}),
        externalAccountId: business.idAplicativo,
      }
    },

    async status(account) {
      if (mock) {
        return {
          status: 'READY',
          message: 'Mock mode: nothing reaches Wompi and no money moves.',
          details: { appId: config(account).appId, mode: 'mock' },
        }
      }
      const business = await client(await credentials(account)).business()
      return {
        status: 'READY',
        ...(business.estaProductivo
          ? {}
          : {
              message:
                'Test mode: Wompi approves every payment and no money moves. Switch the business to production in the Wompi panel when you are ready.',
            }),
        details: {
          business: business.nombre,
          appId: config(account).appId,
          mode: business.estaProductivo ? 'production' : 'test',
        },
      }
    },

    checkout: {
      expiresInMinutes: EXPIRES_IN_MINUTES,

      async start(request, account) {
        if (request.currency !== 'USD') {
          throw new PaymentUnavailableError('Wompi takes payments in US dollars only')
        }
        if (mock) return { externalId: `mock-${request.paymentId}` }
        const link = await client(await credentials(account)).createLink({
          // Tala's payment id: it comes back in the webhook and the reports.
          identificadorEnlaceComercio: request.paymentId,
          monto: dollars(request.amountMinor + request.tipMinor),
          nombreProducto: request.description,
          formaPago: {
            permitirTarjetaCreditoDebido: true,
            permitirPagoConPuntoAgricola: false,
            permitirPagoEnCuotasAgricola: false,
            permitirPagoEnBitcoin: false,
            permitePagoQuickPay: false,
          },
          configuracion: {
            urlWebhook: options.webhookUrl,
            notificarTransaccionCliente: false,
            esMontoEditable: false,
            esCantidadEditable: false,
            cantidadPorDefecto: 1,
            duracionInterfazIntentoMinutos: EXPIRES_IN_MINUTES,
          },
          limitesDeUso: { cantidadMaximaPagosExitosos: 1 },
        })
        return { externalId: String(link.idEnlace) }
      },

      async view(payment, account) {
        if (mock || !payment.externalId) return { mock: true }
        const link = await client(await credentials(account)).link(payment.externalId)
        return { redirectUrl: link.urlEnlace }
      },

      ...(mock
        ? {
            async submit(_payment, _account, data): Promise<ChargeResult> {
              return data.approve === true
                ? { status: 'SUCCESS', reference: 'MOCK' }
                : { status: 'FAILED', failureReason: 'Declined (mock)' }
            },
          }
        : {}),

      async check(payment, account) {
        if (mock || !payment.externalId) return null
        const link = await client(await credentials(account)).link(payment.externalId)
        const all = [
          ...(link.transaccionCompra ? [link.transaccionCompra] : []),
          ...(link.transacciones ?? []),
        ]
        const paid = approved(
          all,
          payment.amountMinor + payment.tipMinor,
          config(account).production === true,
        )
        // Declined attempts aren't final: the customer can try another card on the same page.
        if (!paid) return null
        return { status: 'SUCCESS', reference: paid.codigoAutorizacion || paid.idTransaccion }
      },

      async cancel(payment, account) {
        if (mock || !payment.externalId) return
        await client(await credentials(account)).deactivateLink(payment.externalId)
      },
    },

    webhook: {
      paymentId(body) {
        try {
          const parsed = JSON.parse(body) as {
            EnlacePago?: { IdentificadorEnlaceComercio?: unknown }
          }
          const id = parsed.EnlacePago?.IdentificadorEnlaceComercio
          return typeof id === 'string' ? id : null
        } catch {
          return null
        }
      },
      async verify(body, headers, account) {
        const signature = headers.get('wompi_hash')
        const secret = await account.secret()
        if (!signature || !secret) return false
        return sameHex(signature, await wompiSignature(body, secret))
      },
    },
  }
  return adapter
}
