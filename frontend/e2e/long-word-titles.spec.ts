import { expect, type Locator, test } from '@playwright/test'

/**
 * A title of one long word, with nowhere to break, stays on the screen of a narrow phone. The titles are changed in the
 * API's answers, so nothing is written. Needs PLAYWRIGHT_AUTH_STORAGE_STATE (an account with a game, some recent
 * activity and a finished game night, such as the organizer of `npm run local:setup` after playing one).
 */
const authStorageState = process.env['PLAYWRIGHT_AUTH_STORAGE_STATE']
const LONG_WORD = 'Donaudampfschifffahrtsgesellschaftskapitänsmütze'

/** The same answer with every game's title, in every language, replaced by the long word. */
function withLongTitles(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(withLongTitles)
    if (value === null || typeof value !== 'object') return value
    return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => {
            if (key === 'title' && typeof entry === 'string') return [key, LONG_WORD]
            if (key === 'titleTranslations' && entry) return [key, Object.fromEntries(Object.keys(entry).map((code) => [code, LONG_WORD]))]
            return [key, withLongTitles(entry)]
        }),
    )
}

test.describe('Game titles of one long word', () => {
    test.skip(!authStorageState, 'Set PLAYWRIGHT_AUTH_STORAGE_STATE to a local Clerk storage-state file to run authenticated journeys.')
    test.use({ storageState: authStorageState, viewport: { width: 320, height: 800 } })

    test('stay on the screen on the game page, in recent activity and on History', async ({ page }) => {
        await page.route(/\/(collection|play)\/users\/\d+\//, async (route) => {
            if (route.request().method() !== 'GET') return route.continue()
            const response = await route.fetch()
            if (!response.ok()) return route.fulfill({ response })
            await route.fulfill({ response, json: withLongTitles(await response.json()) })
        })
        const expectOnScreen = async (text: Locator) => {
            await expect(text).toContainText(LONG_WORD)
            const { right, cut } = await text.evaluate((element) => ({
                right: element.getBoundingClientRect().right,
                cut: element.scrollWidth > element.clientWidth,
            }))
            expect(right).toBeLessThanOrEqual(320)
            expect(cut).toBe(false)
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
        }

        await page.goto('/collection')
        const activity = page.locator('app-collection-activity li p').filter({ hasText: LONG_WORD }).first()
        await expectOnScreen(activity)

        await activity.getByRole('link').click()
        await expect(page).toHaveURL(/\/games\/\d+$/)
        await expectOnScreen(page.getByRole('heading', { level: 1 }))

        await page.goto('/play/history')
        await expectOnScreen(page.getByText('Most played:'))
    })
})
