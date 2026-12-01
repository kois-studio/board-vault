import type { Type } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { SkeletonGroupPageComponent } from './skeleton-group-page/skeleton-group-page.component'
import { SkeletonHistoryComponent } from './skeleton-history/skeleton-history.component'
import { SkeletonLibraryComponent } from './skeleton-library/skeleton-library.component'
import { SkeletonPlayedGamesComponent } from './skeleton-played-games/skeleton-played-games.component'
import { SkeletonRecentSessionsComponent } from './skeleton-recent-sessions/skeleton-recent-sessions.component'
import { SkeletonSessionActionsComponent } from './skeleton-session-actions/skeleton-session-actions.component'
import { SkeletonSessionBodyComponent } from './skeleton-session-body/skeleton-session-body.component'
import { SkeletonSessionPageComponent } from './skeleton-session-page/skeleton-session-page.component'
import { SkeletonStandingsComponent } from './skeleton-standings/skeleton-standings.component'

const PULSE = 'motion-safe:animate-pulse'

/** The page skeletons of #260: in the shape of what they stand for, and pulsing once, never one layer over another. */
describe('page skeletons (#260)', () => {
    const create = <T>(type: Type<T>, inputs: Record<string, unknown> = {}) => {
        const fixture = TestBed.createComponent(type)
        for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value)
        fixture.detectChanges()
        return fixture.nativeElement as HTMLElement
    }
    const pulsing = (element: HTMLElement) => [element, ...element.querySelectorAll('*')].filter((node) => node.classList.contains(PULSE))

    it('gives the played games one card each, up to four, and an empty box for none', () => {
        expect(create(SkeletonPlayedGamesComponent, { count: 2 }).querySelectorAll('li')).toHaveLength(2)
        expect(create(SkeletonPlayedGamesComponent, { count: 9 }).querySelectorAll('li')).toHaveLength(4)
        const none = create(SkeletonPlayedGamesComponent, { count: 0 })
        expect(none.querySelectorAll('li')).toHaveLength(0)
        expect(none.querySelector('.border-dashed')).not.toBeNull()
        // "Mark a game as played" for someone running the night.
        expect(create(SkeletonPlayedGamesComponent, { count: 1 }).querySelector('.mt-6')).toBeNull()
        expect(create(SkeletonPlayedGamesComponent, { count: 1, markable: true }).querySelectorAll('.mt-6 .grid > div')).toHaveLength(2)
    })

    it('shapes a game night’s body from what the night already says', () => {
        const planned = create(SkeletonSessionBodyComponent, { played: null, shortlisted: 2, people: 9 })
        expect(planned.querySelector('[data-testid="played-games-skeleton"]')).toBeNull()
        expect(planned.querySelectorAll('[data-testid="shortlist-skeleton"] li')).toHaveLength(2)
        expect(planned.querySelectorAll('[data-testid="people-skeleton"] li')).toHaveLength(6)

        const played = create(SkeletonSessionBodyComponent, { played: 3, shortlisted: 0, scheduled: false, people: 0 })
        expect(played.querySelectorAll('[data-testid="played-games-skeleton"] li')).toHaveLength(3)
        expect(played.querySelector('[data-testid="shortlist-skeleton"] .border-dashed')).not.toBeNull()
        expect(played.querySelectorAll('[data-testid="people-skeleton"] li')).toHaveLength(1)
    })

    it('holds the place of the answer and the buttons only when they are likely to show', () => {
        expect(create(SkeletonSessionActionsComponent).children).toHaveLength(0)
        expect(create(SkeletonSessionActionsComponent, { rsvp: true }).children).toHaveLength(1)
        expect(create(SkeletonSessionActionsComponent, { rsvp: true, actions: true }).children).toHaveLength(2)
        expect(create(SkeletonSessionActionsComponent, { actions: true, hint: true }).children).toHaveLength(2)
        // The line under the buttons comes only with the buttons.
        expect(create(SkeletonSessionActionsComponent, { hint: true }).children).toHaveLength(0)
    })

    it('pulses once on its own, and not at all inside another skeleton', () => {
        const alone = create(SkeletonPlayedGamesComponent, { count: 1 })
        expect(alone.classList.contains(PULSE)).toBe(true)
        expect(create(SkeletonPlayedGamesComponent, { count: 1, nested: true }).classList.contains(PULSE)).toBe(false)
        expect(alone.getAttribute('aria-hidden')).toBe('true')

        for (const page of [create(SkeletonSessionPageComponent), create(SkeletonGroupPageComponent), create(SkeletonHistoryComponent)]) {
            expect(pulsing(page)).toEqual([page])
        }
        const sections: Array<Type<unknown>> = [SkeletonRecentSessionsComponent, SkeletonStandingsComponent, SkeletonLibraryComponent]
        for (const section of sections) {
            expect(create(section).classList.contains(PULSE)).toBe(true)
            expect(create(section, { nested: true }).classList.contains(PULSE)).toBe(false)
        }
    })

    it('draws the group page in the layout of #390, top to bottom (#394)', () => {
        const page = create(SkeletonGroupPageComponent)
        const blocks = ['next-night-skeleton', 'pulse-skeleton', 'recent-sessions-skeleton', 'standings-skeleton', 'library-skeleton']
        // In the order the page shows them (querySelectorAll lists in document order).
        const shown = [...page.querySelectorAll('[data-testid]')].map((element) => element.getAttribute('data-testid'))

        expect(shown.filter((id) => id !== null && blocks.includes(id))).toEqual(blocks)
        // Next to its own screen-reader label, on the group page.
        expect(page.getAttribute('aria-hidden')).toBe('true')
        // One line for the next night, and the band's three numbers: no switcher card, no big coloured card.
        expect(page.querySelectorAll('[data-testid="pulse-count-skeleton"]')).toHaveLength(3)
        expect(page.querySelector('.bg-bv-primary, .rounded-2xl.p-6')).toBeNull()
        expect(page.querySelector('[data-testid="next-night-skeleton"]')?.classList).toContain('min-h-14')
    })

    it('draws recent game nights as History cards, one under another, with the link to all of them', () => {
        const sessions = create(SkeletonRecentSessionsComponent)
        const cards = sessions.querySelectorAll(':scope > ul > li')

        expect(cards).toHaveLength(3)
        expect(sessions.querySelector(':scope > ul')?.classList).toContain('space-y-4')
        expect(sessions.querySelector('.lg\\:grid-cols-3')).toBeNull()
        // The calendar tile of `app-history-entry`.
        expect(cards[0]?.querySelector('.h-14.w-14')).not.toBeNull()
        // The games three across in a wide card, as in `app-history-entry`.
        expect(cards[0]?.querySelector('.grid')?.classList).toContain('@3xl:grid-cols-3')
        expect(sessions.querySelector(':scope > .mt-5')).not.toBeNull()
    })

    it('draws History as the page does: the numbers and filters, the most played game, then a month of cards', () => {
        const history = create(SkeletonHistoryComponent)
        const cards = history.querySelectorAll(':scope > ul > li')

        // Next to the page's own "Loading history…", so it says nothing itself.
        expect(history.getAttribute('aria-hidden')).toBe('true')
        expect(history.querySelector('[role="status"], [aria-label]')).toBeNull()
        expect(history.querySelectorAll('[data-testid="history-stat-skeleton"]')).toHaveLength(4)
        expect(history.querySelectorAll('[data-testid="history-filter-skeleton"]')).toHaveLength(2)
        expect(history.querySelector(':scope > ul')?.classList).toContain('space-y-4')
        expect(cards).toHaveLength(3)
        // The History card, not the old 96 px game boxes in two columns.
        expect(cards[0]?.querySelector('.h-14.w-14')).not.toBeNull()
        expect(history.querySelector('.h-24.w-24, .lg\\:grid-cols-2')).toBeNull()
    })

    it('draws the library as the compact cards, three across on wide screens', () => {
        const library = create(SkeletonLibraryComponent)
        const grid = library.querySelector(':scope > .grid')

        expect(grid?.classList).toContain('xl:grid-cols-3')
        expect(grid?.children).toHaveLength(6)
        expect(grid?.querySelector('.h-20.w-20')).not.toBeNull()
    })
})
