// Run from frontend with node scripts/render-share-cards.mjs after changing the example.
import { chromium } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { landingMessages } from './landing-messages.mjs'

const svg = name => 'data:image/svg+xml;base64,' + readFileSync('public/' + name + '.svg').toString('base64')
const browser = await chromium.launch()
try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, offline: true })
    for (const locale of Object.keys(JSON.parse(readFileSync('src/locale/manifest.json', 'utf8')))) {
        const translate = landingMessages(locale)
        await page.setContent(`<!doctype html><html lang="${locale}"><style>
            body{margin:0;display:grid;grid-template-columns:1fr 410px;align-items:center;gap:46px;padding:70px;
                height:630px;box-sizing:border-box;font:700 40px Arial,sans-serif;background:#f3edf9;color:#24121e}
            header{display:flex;align-items:center;gap:16px}
            h1{font-size:82px;letter-spacing:-4px;line-height:1.04;text-wrap:balance;margin:40px 0}
            article{padding:32px;background:white;border-radius:32px;box-shadow:0 12px 40px #6b1b5d22;transform:rotate(4deg)}
            article img{border-radius:16px;display:block;margin-bottom:20px}
            small{display:block;color:#8a2c7a;font-size:30px;margin-top:8px}
        </style><main><header><img src="${svg('favicon')}" width="48">Board Vault</header><h1></h1></main>
        <article><img src="${svg('images/landing/carcassonne')}" width="346">Carcassonne<small>2–5 · 35 min</small></article></html>`)
        await page.locator('h1').evaluate((node, text) => { node.textContent = text }, translate('What can we play tonight?'))
        await page.evaluate(() => Promise.all(Array.from(document.images, image => image.decode())))
        await page.screenshot({ path: `public/images/game-night-${locale}.png` })
    }
} finally {
    await browser.close()
}
