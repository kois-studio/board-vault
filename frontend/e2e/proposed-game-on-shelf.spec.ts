import { expect, type Page, test } from '@playwright/test'

/**
 * #385: a game you propose for your shelf or wishlist is there at once, as the proposal, marked "Waiting for
 * review", and opens your proposals. The account's proposals are read from the API and two pending ones are added
 * on the way back, so nothing is written. Needs PLAYWRIGHT_AUTH_STORAGE_STATE (any signed-in local account, such as
 * the organizer of `npm run local:setup`).
 */
const authStorageState = process.env['PLAYWRIGHT_AUTH_STORAGE_STATE']

const pending = (id: number, title: string, addTo: 'shelf' | 'wishlist') => ({
    id,
    submittedBy: 0,
    status: 'pending',
    title,
    titleLanguage: 'en',
    otherTitles: [],
    // Never shown before review: the card keeps the placeholder cover.
    imageUrl: 'https://example.com/not-reviewed.png',
    gameAvgDuration: null,
    minPlayers: null,
    maxPlayers: null,
    proposedTags: null,
    notes: null,
    reviewedBy: null,
    reviewedAt: null,
    reviewNotes: null,
    createdGameId: null,
    submittedAt: '2026-12-01T10:00:00.000Z',
    addTo,
})

async function withPendingProposals(page: Page): Promise<void> {
    await page.route(/\/profile\/users\/\d+\/proposals$/, async (route) => {
        if (route.request().method() !== 'GET') return route.continue()
        const response = await route.fetch()
        const proposals = (await response.json()) as Array<Record<string, unknown>>
        await route.fulfill({
            response,
            json: [pending(990001, 'Lanterns of the Far Shelf', 'shelf'), pending(990002, 'Wishful Harbour', 'wishlist'), ...proposals],
        })
    })
}

test.describe('A proposed game waiting for review', () => {
    test.skip(!authStorageState, 'Set PLAYWRIGHT_AUTH_STORAGE_STATE to a local Clerk storage-state file to run authenticated journeys.')
    test.use({ storageState: authStorageState })

    for (const [path, title, other] of [
        ['/collection/games', 'Lanterns of the Far Shelf', 'Wishful Harbour'],
        ['/collection/wishlist', 'Wishful Harbour', 'Lanterns of the Far Shelf'],
    ] as const) {
        test(`is on ${path} at once, marked and linked to your proposals`, async ({ page }) => {
            await withPendingProposals(page)
            await page.goto(path)

            const waiting = page.getByRole('region', { name: 'Waiting for review' })
            await expect(waiting).toBeVisible({ timeout: 30_000 })
            const card = waiting.getByRole('link', { name: new RegExp(title) })

            await expect(card).toHaveAttribute('href', '/submissions')
            await expect(card).toContainText('Waiting for review')
            await expect(waiting.getByText(other)).toHaveCount(0)
            await expect(waiting.locator('img[src*="not-reviewed"]')).toHaveCount(0)

            await card.click()
            await expect(page).toHaveURL(/\/submissions$/)
        })
    }
})
