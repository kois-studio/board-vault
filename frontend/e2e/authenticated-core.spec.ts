import { expect, test } from '@playwright/test'

const authStorageState = process.env['PLAYWRIGHT_AUTH_STORAGE_STATE']

test.describe('authenticated core navigation', () => {
    test.skip(!authStorageState, 'Set PLAYWRIGHT_AUTH_STORAGE_STATE to a local Clerk storage-state file to run authenticated journeys.')
    test.use({ storageState: authStorageState })

    test('opens the dashboard overview', async ({ page }) => {
        await page.goto('/dashboard')

        await expect(page.getByRole('heading', { level: 1, name: /^(Hi|Welcome)\b/ })).toBeVisible()
        // Whatever the account's state, Home has somewhere to start a group.
        await expect(page.getByRole('link', { name: /Create (a|your first) group|New group/ }).first()).toHaveAttribute('href', '/create-group')
    })

    test('exposes working dashboard destinations', async ({ page }) => {
        await page.goto('/dashboard')

        await expect(page.getByRole('heading', { level: 1, name: /^(Hi|Welcome)\b/ })).toBeVisible()
        await expect(page.getByRole('navigation', { name: 'Section navigation' }).getByRole('link')).toHaveText(['Home', 'Collection', 'Play'])
    })

    test('opens groups and collection entry points', async ({ page }) => {
        // Groups live on Home; the old URL redirects there.
        await page.goto('/groups')

        await expect(page).toHaveURL(/\/dashboard$/)
        await expect(page.getByRole('heading', { level: 1, name: /^(Hi|Welcome)\b/ })).toBeVisible()

        await page.goto('/collection')

        // Collection opens on a page with one card per subpage.
        await expect(page.getByRole('heading', { name: 'Collection', level: 1 })).toBeVisible()
        await expect(page.getByRole('link', { name: 'Add games' })).toBeVisible()
        await page.getByRole('main').getByRole('link', { name: /My Games/ }).click()
        await expect(page).toHaveURL(/\/collection\/games$/)
    })

    test('explains when a group is no longer available', async ({ page }) => {
        await page.goto('/groups/999999')

        await expect(page.getByRole('alert')).toContainText('This group is not available')
        await expect(page.getByRole('link', { name: 'Back to groups', exact: true })).toHaveAttribute('href', '/dashboard')
    })

    test('keeps the whole header on a narrow phone, also with large text', async ({ page }) => {
        const name = page.getByRole('link', { name: 'Board Vault home' }).getByText('Board Vault', { exact: true })
        const avatar = page.locator('app-profile-menu button').first()
        for (const [width, textSize, showsName] of [
            [375, 'default', true],
            [320, 'larger', false],
        ] as const) {
            await page.setViewportSize({ width, height: 800 })
            await page.goto('/dashboard')
            await page.evaluate((size) => (document.documentElement.dataset['textSize'] = size), textSize)

            await expect(avatar).toBeInViewport({ ratio: 1 })
            // A name that does not fit is left out whole, and the logo stays.
            await expect(name).toBeInViewport({ ratio: showsName ? 1 : 0 })
            await expect(page.locator('app-layout-header app-logo')).toBeInViewport({ ratio: 1 })
        }
    })

    test('gives image-only group game links accessible names', async ({ page }) => {
        const groupId = process.env['PLAYWRIGHT_GROUP_ID']
        test.skip(!groupId, 'Set PLAYWRIGHT_GROUP_ID to a disposable local group to run the rendered group accessibility check.')

        await page.setViewportSize({ width: 375, height: 900 })
        await page.goto(`/groups/${groupId}`)

        const documentWidth = await page.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth }))
        expect(documentWidth.document).toBeLessThanOrEqual(documentWidth.viewport)

        // Only the cover links: a link with a title, such as Most played, is named by its text.
        const coverLinks = page.locator('a[href^="/games/"]:has(image-background)')
        await expect(coverLinks.first()).toBeVisible()
        for (const link of await coverLinks.all()) await expect(link).toHaveAttribute('aria-label', /^View /)

        // In the order the sections appear; Standings only once the group has stats.
        const areas = (await page.getByRole('navigation', { name: 'Group workspace areas' }).locator('a').allTextContents()).map((text) => text.trim())
        expect(areas.filter((area) => area !== 'Standings')).toEqual(['History', 'Library', 'Games to buy', 'People', 'What changed'])

        await page.goto('/play/history')
        const historyGameLinks = page.locator('a[href^="/games/"]')
        if (await historyGameLinks.count()) {
            await expect(historyGameLinks.first()).toHaveAccessibleName(/^View /)
        }
    })

    test('opens the past-session recorder', async ({ page }) => {
        await page.goto('/play/log-session')

        await expect(page.getByRole('heading', { name: 'Record a session', level: 1 })).toBeVisible()
        await expect(page.getByText(/Pick the group, the day, and who came/i)).toBeVisible()
        await expect(page.getByRole('link', { name: 'Plan a game night', exact: true })).toHaveAttribute('href', '/play/upcoming-sessions?plan=1')
    })

    test('opens upcoming sessions with a scheduling action', async ({ page }) => {
        await page.goto('/play/upcoming-sessions')

        await expect(page.getByRole('heading', { name: 'Upcoming' })).toBeVisible()
        // A link straight to the group when there is only one, otherwise a button that asks which group.
        await expect(page.locator('a, button').filter({ hasText: 'Plan a session' }).first()).toBeVisible()
    })

    test('opens completed session history', async ({ page }) => {
        await page.goto('/play/history')

        await expect(page.getByRole('heading', { name: /History/i })).toBeVisible()
        await expect(page.getByRole('link', { name: 'Record a session' }).first()).toBeVisible()
    })

    test('recovers from a stale history group filter', async ({ page }) => {
        await page.goto('/play/history?groupId=999999')

        await expect(page.getByRole('alert')).toContainText('That group is not available')
        await expect(page.getByRole('link', { name: 'Back to your groups', exact: true })).toHaveAttribute('href', '/dashboard')
    })

    test('shows a toast above the bottom bar on a phone, and at the bottom without one', async ({ page }) => {
        // The change fails, so the account keeps its wishlist.
        await page.route(/\/wishlist$/, (route) => (route.request().method() === 'GET' ? route.fallback() : route.fulfill({ status: 500, json: {} })))
        const toast = page.locator('app-toast').getByRole('alert')
        const bottomOf = async () => {
            await page.goto('/collection/browse')
            await page.locator('app-wishlist-toggle button').first().click()
            await expect(toast).toBeVisible()
            await toast.evaluate((element) => Promise.all((element.parentElement?.getAnimations() ?? []).map((animation) => animation.finished)))
            return toast.evaluate((element) => element.getBoundingClientRect().bottom)
        }

        await page.setViewportSize({ width: 375, height: 800 })
        const bottom = await bottomOf()
        const bar = await page.locator('app-layout-bottom-tabs nav').boundingBox()
        expect(bottom).toBeLessThan(bar?.y ?? 0)

        await page.setViewportSize({ width: 1280, height: 800 })
        expect(await bottomOf()).toBeGreaterThan(770)
    })

    test('opens explainable game recommendations', async ({ page }) => {
        await page.goto('/play/recommendations')

        await expect(page.getByRole('heading', { name: /(?:What should .* play|Decide what to play)/i })).toBeVisible()
        await expect(page.locator('body')).toContainText(/Create or join a group first|Who is coming\?/i)
    })
})
