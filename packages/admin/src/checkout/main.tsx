import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../index.css'
import './theme.css'
import { Toaster } from '@talajs/ui/components/sonner'
import { ThemeProvider } from '@talajs/ui/theme-provider'
import { OrderStatus } from './order'
import { checkoutApi } from './page'
import { Pay } from './pay'

/**
 * The customer's checkout page: its own small entry, with nothing of the admin (no sign-in,
 * router or menus). `serveCheckout` writes the API's address into the page.
 */
const apiBase =
  document.querySelector<HTMLMetaElement>('meta[name="tala-api-base"]')?.content || '/tala'
// The token is the last part of the path: <checkout base>/<token>, or an online order's status
// page at <checkout base>/order/<token>.
const parts = location.pathname.split('/').filter(Boolean)
const token = decodeURIComponent(parts.at(-1) ?? '')
const isOrder = parts.at(-2) === 'order'

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <ThemeProvider>
      <QueryClientProvider client={new QueryClient()}>
        {isOrder ? (
          <OrderStatus token={token} api={checkoutApi(apiBase)} />
        ) : (
          <Pay token={token} api={checkoutApi(apiBase)} />
        )}
        <Toaster />
      </QueryClientProvider>
    </ThemeProvider>
  </StrictMode>,
)
