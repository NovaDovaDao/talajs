// Drive the admin in headless Chromium and save screenshots. Run from packages/register (it has
// Playwright): node <this file> <admin-port> <tenant-id> <service-token> <out-dir>
// Edit the steps below for what you need to see. On macOS, Ctrl+A doesn't select all in a
// field: clear fields with locator.fill('').
import { chromium } from 'playwright'

const [, , port, tenantId, token, out = '/tmp/tala-shots'] = process.argv
const base = `http://127.0.0.1:${port}`
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1360, height: 860 } })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
// Token sign-in (public/tala-admin.json has mode "token"): the admin reads it from here.
await page.addInitScript((t) => sessionStorage.setItem('tala-admin:token', t), token)
const shot = (name) => page.screenshot({ path: `${out}/${name}.png` })

await page.goto(`${base}/t/${tenantId}`)
await page.getByText('Open tabs').first().waitFor()
await shot('overview')

await page.keyboard.press('Control+k')
await page.keyboard.type('cro')
await page.getByRole('option', { name: /Croissant/ }).waitFor()
await shot('palette')
await page.keyboard.press('Escape')
// Shortcuts are ignored while any dialog is open, including one still animating closed.
await page.getByRole('dialog').waitFor({ state: 'detached' })

await page.keyboard.press('g')
await page.keyboard.press('i')
await page.getByLabel('Search items').waitFor()
await shot('items')

console.log('url', page.url())
console.log('console errors', JSON.stringify(errors.slice(0, 10)))
await browser.close()
