import { join } from 'node:path'
import { expect, test } from '@playwright/test'

/**
 * #380: on Reviews, a game with a long title is cut with an ellipsis and its stars stay inside the card, at every
 * width, like the rows with short titles. The account's ratings are read from the API and given long titles on the
 * way back, so nothing is written. Needs PLAYWRIGHT_AUTH_STORAGE_STATE (an account with at least one rating, such
 * as the organizer of `npm run local:setup`). Writes a screenshot per width to PLAYWRIGHT_REVIEWS_SCREENSHOTS if set.
 */
const authStorageState = process.env['PLAYWRIGHT_AUTH_STORAGE_STATE']
const screenshotDirectory = process.env['PLAYWRIGHT_REVIEWS_SCREENSHOTS']

/** The title Bruno saw overflow, one longer still, and one word with nowhere to break. */
const LONG_TITLES = [
    'Clank! Una Aventura de Construcción de Mazos',
    'Clank! Una Aventura de Construcción de Mazos: Expedición en las Catacumbas del Templo Perdido',
    'Supercalifragilisticexpialidociousboardgameoftheyear',
]

test.describe('Reviews with long game titles', () => {
    test.skip(!authStorageState, 'Set PLAYWRIGHT_AUTH_STORAGE_STATE to a local Clerk storage-state file to run authenticated journeys.')
    test.use({ storageState: authStorageState })

    test('cuts a long title and keeps the stars inside the card, from phones to wide screens', async ({ page }) => {
        await page.route(/\/collection\/users\/\d+\/reviews$/, async (route) => {
            if (route.request().method() !== 'GET') return route.continue()
            const response = await route.fetch()
            const reviews = (await response.json()) as Array<{ gameId: number; gameData: { title?: string; titleTranslations?: Record<string, string> } }>
            // No expect in here: a failure would only hang the page. An account without ratings fails on the rows below.
            // The account's ratings, with long titles in every language, plus a short one to line them up against.
            const renamed = reviews.map((review, index) => {
                const title = index === reviews.length - 1 && reviews.length > 1 ? 'Root' : LONG_TITLES[index % LONG_TITLES.length]
                const languages = ['en', 'es', 'fr', 'de', 'it', ...Object.keys(review.gameData.titleTranslations ?? {})]
                const titleTranslations = Object.fromEntries(languages.map((code) => [code, title]))
                return { ...review, gameData: { ...review.gameData, title, titleTranslations } }
            })
            await route.fulfill({ response, json: renamed })
        })

        for (const width of [375, 640, 1024, 1280, 1600]) {
            await page.setViewportSize({ width, height: 900 })
            await page.goto('/collection/reviews')
            const rows = page.getByRole('region', { name: /Your ratings/ }).locator('app-review-row')
            await expect(rows.first(), 'the account needs at least one rating').toBeVisible()
            if (screenshotDirectory) {
                // The usage notice floats over the page for a new browser; leave it out of the picture, without answering it.
                await page.getByRole('region', { name: /Your ratings/ }).screenshot({
                    path: join(screenshotDirectory, `reviews-${width}.png`),
                    style: 'app-usage-notice { display: none !important; }',
                })
            }

            const measured = await rows.evaluateAll((elements) =>
                elements.map((row) => {
                    const card = (row.firstElementChild as HTMLElement).getBoundingClientRect()
                    const stars = (row.querySelector('[role="group"]') as HTMLElement).getBoundingClientRect()
                    const title = row.querySelector('h3') as HTMLElement
                    return {
                        title: title.textContent?.trim() ?? '',
                        hover: title.title,
                        cut: title.scrollWidth > title.clientWidth,
                        starsInside: stars.left >= card.left - 0.5 && stars.right <= card.right + 0.5,
                        starsRightGap: Math.round(card.right - stars.right),
                    }
                }),
            )
            const pageOverflows = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)

            expect(pageOverflows, `the page scrolls sideways at ${width}px`).toBe(false)
            for (const row of measured) {
                expect(row.starsInside, `the stars of ${row.title} leave the card at ${width}px`).toBe(true)
                // The full title is there (the link's name and the hover text), only drawn shorter.
                expect(row.hover).toBe(row.title)
            }
            expect(measured.some((row) => row.cut), `no long title is cut at ${width}px`).toBe(true)
            // Beside the title (sm and up), every row's stars end the same distance from the card's edge.
            if (width >= 640) expect(new Set(measured.map((row) => row.starsRightGap)).size, `stars out of line at ${width}px`).toBe(1)
        }
    })
})
