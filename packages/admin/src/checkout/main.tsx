import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../index.css'
import { Toaster } from '@talajs/ui/components/sonner'
import { ThemeProvider } from '@talajs/ui/theme-provider'
import { checkoutApi } from './page'
import { Pay } from './pay'

/**
 * The customer's checkout page: its own small entry, with nothing of the admin (no sign-in,
 * router or menus). `serveCheckout` writes the API's address into the page.
 */
const apiBase =
  document.querySelector<HTMLMetaElement>('meta[name="tala-api-base"]')?.content || '/tala'
// The token is the last part of the path: <checkout base>/<token>.
const token = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() ?? '')

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <ThemeProvider>
      <QueryClientProvider client={new QueryClient()}>
        <Pay token={token} api={checkoutApi(apiBase)} />
        <Toaster />
      </QueryClientProvider>
    </ThemeProvider>
  </StrictMode>,
)
