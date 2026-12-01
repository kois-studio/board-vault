import { join } from 'node:path'
import { expect, type Page, test } from '@playwright/test'

/**
 * #387: a game without artwork, or whose artwork does not load, shows its title tile: the title on a colour picked
 * from its id, the same on the shelf and on its page, readable at every width, and no request to /artwork for it.
 * The account's games are read from the API and changed on the way back (one without an address, one with an
 * address that fails), so nothing is written. Needs PLAYWRIGHT_AUTH_STORAGE_STATE (an account with at least two games,
 * such as the organizer of `npm run local:setup`). Writes screenshots to PLAYWRIGHT_TILE_SCREENSHOTS if set.
 */
const authStorageState = process.env['PLAYWRIGHT_AUTH_STORAGE_STATE']
const screenshotDirectory = process.env['PLAYWRIGHT_TILE_SCREENSHOTS']

const NO_ARTWORK = ''
const BROKEN_ARTWORK = 'https://artwork.invalid/broken.webp'

type Game = { id: number; imageUrl: string }

/** The first game loses its artwork, the second gets an address that fails; returns their ids. */
async function changeArtwork(page: Page): Promise<{ withoutArtwork: Promise<number>; brokenArtwork: Promise<number> }> {
    let resolveWithout: (id: number) => void = () => undefined
    let resolveBroken: (id: number) => void = () => undefined
    const withoutArtwork = new Promise<number>((resolve) => (resolveWithout = resolve))
    const brokenArtwork = new Promise<number>((resolve) => (resolveBroken = resolve))
    let ids: Array<number> = []
    await page.route(BROKEN_ARTWORK, (route) => route.fulfill({ status: 404, body: '' }))
    await page.route(/\/collection\/users\/\d+\/games$/, async (route) => {
        if (route.request().method() !== 'GET') return route.continue()
        const response = await route.fetch()
        const games = (await response.json()) as Array<Game>
        ids = games.slice(0, 2).map((game) => game.id)
        resolveWithout(ids[0])
        resolveBroken(ids[1])
        const changed = games.map((game, index) => (index === 0 ? { ...game, imageUrl: NO_ARTWORK } : index === 1 ? { ...game, imageUrl: BROKEN_ARTWORK } : game))
        await route.fulfill({ response, json: changed })
    })
    // The game page of the first game, without artwork too.
    await page.route(/\/collection\/users\/\d+\/games\/\d+$/, async (route) => {
        if (route.request().method() !== 'GET') return route.continue()
        const response = await route.fetch()
        const view = (await response.json()) as { gameData: Game }
        if (view.gameData.id !== ids[0]) return route.fulfill({ response })
        await route.fulfill({ response, json: { ...view, gameData: { ...view.gameData, imageUrl: NO_ARTWORK } } })
    })
    return { withoutArtwork, brokenArtwork }
}

test.describe('Title tile for games without artwork', () => {
    test.skip(!authStorageState, 'Set PLAYWRIGHT_AUTH_STORAGE_STATE to a local Clerk storage-state file to run authenticated journeys.')
    test.use({ storageState: authStorageState })

    test('shows the title tile on the shelf and on the game page, in the same colour, at every width', async ({ page }) => {
        const artworkRequests: Array<string> = []
        page.on('request', (request) => {
            if (request.url().includes('/artwork/')) artworkRequests.push(request.url())
        })
        const { withoutArtwork, brokenArtwork } = await changeArtwork(page)

        for (const width of [375, 1280]) {
            await page.setViewportSize({ width, height: 900 })
            await page.goto('/collection/games')
            const firstId = await withoutArtwork
            const secondId = await brokenArtwork
            const card = (id: number) => page.locator(`a[href="/games/${id}"]`)

            // Without an address: the tile, with the title shown under the card.
            const title = (await card(firstId).locator('h3').textContent())?.trim() ?? ''
            const tile = card(firstId).locator('app-title-tile')
            await expect(tile).toBeVisible()
            await expect(tile).toHaveAttribute('aria-hidden', 'true')
            await expect(tile.locator('.tile-title')).toHaveText(title)
            await expect(card(firstId).getByRole('img', { name: `${title} cover unavailable` })).toBeVisible()
            await expect(card(firstId).locator('img')).toHaveCount(0)

            // An address that fails: the tile, not "Artwork unavailable".
            await expect(card(secondId).locator('app-title-tile')).toBeVisible()
            await expect(card(secondId)).not.toContainText('Artwork unavailable')

            const measured = await tile.evaluate((element) => {
                const style = getComputedStyle(element)
                const text = element.querySelector('.tile-title') as HTMLElement
                const box = element.getBoundingClientRect()
                const words = text.getBoundingClientRect()
                return {
                    background: style.backgroundColor,
                    width: box.width,
                    textInside: words.left >= box.left - 0.5 && words.right <= box.right + 0.5 && words.bottom <= box.bottom + 0.5,
                    textVisible: getComputedStyle(text).display !== 'none',
                }
            })
            expect(measured.width, `the tile fills the card at ${width}px`).toBeGreaterThan(100)
            expect(measured.textVisible, `the title shows, not the initials, at ${width}px`).toBe(true)
            expect(measured.textInside, `the title stays inside the tile at ${width}px`).toBe(true)
            expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), `the page scrolls sideways at ${width}px`).toBe(false)
            if (screenshotDirectory) {
                await page.screenshot({ path: join(screenshotDirectory, `shelf-${width}.png`), style: 'app-usage-notice { display: none !important; }' })
            }

            // The game's page: the same tile, in the same colour. Opened by address: in a new browser the usage notice
            // floats over the cards, and it is never answered here.
            await page.goto(`/games/${firstId}`)
            const cover = page.locator('section[aria-labelledby="game-title"] app-title-tile')
            await expect(cover).toBeVisible()
            await expect(cover.locator('.tile-title')).toHaveText(title)
            expect(await cover.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(measured.background)
            if (screenshotDirectory) {
                await page.screenshot({ path: join(screenshotDirectory, `game-${width}.png`), style: 'app-usage-notice { display: none !important; }' })
            }
        }

        const firstId = String(await withoutArtwork)
        expect(artworkRequests.filter((url) => /\/artwork\/(\d+)-/.exec(url)?.[1] === firstId), 'no /artwork request for a game without artwork').toEqual([])
    })
})
