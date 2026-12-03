import { signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideRouter } from '@angular/router'
import { of } from 'rxjs'
import { Api } from '../../api/api'
import { ToastService } from '../../components/toast/toast.service'
import { type ResourceStatus } from '../../core/async/resource-state'
import { withStates } from '../../core/async/resource-state.testing'
import { DataService } from '../../core/services/data.service'
import { DashboardPageComponent } from './dashboard-page.component'

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()

function meet(id: number, groupId: number, days: number, status = 'scheduled', gamesToBring: Array<number> = []) {
    return {
        id,
        groupId,
        createdBy: 1,
        meetDate: inDays(days),
        isConfirmed: false,
        status,
        timezone: 'Europe/Madrid',
        notes: null,
        myRsvpStatus: null,
        gamesToBring,
    }
}

function group(id: number, name: string) {
    return {
        id,
        name,
        createdBy: 1,
        createdAt: '2026-09-01T10:00:00.000Z',
        members: [{ id: 1, username: 'dawichi', displayName: 'David', avatar: null, games: [], reviews: [] }],
        placeholders: [],
    }
}

const emptyNight = { attendeeStatuses: [], participants: [], participantStatuses: [], plannedGames: [], gameVotes: [] }

/** `statuses` makes a list load or fail: `{ userHistory: 'error' }` (#256). */
async function renderHome(overrides: Record<string, unknown> = {}, statuses: Record<string, ResourceStatus> = {}) {
    const dataService = {
        currentUser: signal({ id: 1, username: 'dawichi', displayName: 'David', avatar: null }),
        userGroups: signal([]),
        userMeets: signal([]),
        userHistory: signal([]),
        userHistorySummary: signal<unknown>({ nights: 0, gamesPlayed: 0, uniqueGames: 0, people: 0, mostPlayed: null, myMostPlayed: [] }),
        userGames: signal([]),
        userReviews: signal([]),
        userInvitations: signal([]),
        invitationsGroupIndex: signal({}),
        answerSession: vi.fn(),
        refreshUserHistory: vi.fn(),
        ...overrides,
    }

    await TestBed.configureTestingModule({
        imports: [DashboardPageComponent],
        providers: [
            { provide: DataService, useValue: withStates(dataService, statuses) },
            {
                provide: Api,
                useValue: {
                    getSessionDetailsById: () => of(emptyNight),
                    getHomePreferences: () => of({ pinnedGroupIds: [], groupOrder: 'recent', dismissedRatingGameIds: [] }),
                },
            },
            { provide: ToastService, useValue: { error: vi.fn() } },
            provideRouter([]),
        ],
    }).compileComponents()

    const fixture = TestBed.createComponent(DashboardPageComponent)
    fixture.detectChanges()
    return fixture
}

const text = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ') ?? ''

describe('DashboardPageComponent (Home)', () => {
    describe('a new account', () => {
        it('points at the first group and shows nothing that is still empty', async () => {
            const fixture = await renderHome()
            const element = fixture.nativeElement as HTMLElement

            expect(element.querySelector('h1')?.textContent).toContain('Welcome, David')
            expect(text(element)).toContain('Create your first group')
            expect(text(element)).toContain('Getting set up')
            expect(text(element)).not.toContain('Next game night')
            expect(text(element)).not.toContain('Your history')
            expect(text(element)).not.toContain('Plan a game night')
        })

        it('ticks off the games once some are on the shelf', async () => {
            const fixture = await renderHome({ userGames: signal([{ id: 1, titleTranslations: { en: 'Azul' } }]) })

            expect(text(fixture.nativeElement)).toContain('1 of 3 done')
            expect(text(fixture.nativeElement)).toContain('Add the games you own (done)')
        })

        // #256: an empty shelf is only claimed once the shelf has loaded.
        for (const status of ['loading', 'error'] as const) {
            it(`never says "0 of 3 done" or asks for games while your games are ${status === 'loading' ? 'loading' : 'unavailable'}`, async () => {
                const fixture = await renderHome({}, { userGames: status })

                expect(text(fixture.nativeElement)).toContain('Getting set up')
                expect(text(fixture.nativeElement)).not.toContain('of 3 done')
            })
        }

        it('says "0 of 3 done" once your shelf has loaded empty', async () => {
            const fixture = await renderHome()

            expect(text(fixture.nativeElement)).toContain('0 of 3 done')
        })
    })

    describe('with one group', () => {
        const oneGroup = { userGroups: signal([group(10, 'Friday crew')]) }

        it('leads with the soonest night and lists the next two below it', async () => {
            const fixture = await renderHome({
                ...oneGroup,
                userMeets: signal([
                    meet(1, 10, 20),
                    meet(2, 10, 2),
                    meet(3, 10, 5),
                    meet(4, 10, 9),
                    meet(5, 10, -10, 'completed'),
                    meet(6, 10, 1, 'cancelled'),
                ]),
            })
            const element = fixture.nativeElement as HTMLElement

            expect(element.querySelector('h1')?.textContent).toContain('Hi, David')
            expect(fixture.componentInstance.nextNight()?.id).toBe(2)
            expect(element.querySelector('app-next-night-card a[href="/sessions/2"]')).not.toBeNull()
            const later = Array.from(element.querySelectorAll('ul[aria-label="Later game nights"] a')).map((link) =>
                link.getAttribute('href'),
            )
            expect(later).toEqual(['/sessions/3', '/sessions/4'])
        })

        it('leads with a night in progress, even many hours after it started, and drops nights long over', async () => {
            const fixture = await renderHome({
                ...oneGroup,
                // A night still on 20 hours after its date (#96); one started three weeks ago and never finished, waiting for results.
                userMeets: signal([meet(7, 10, -20 / 24, 'active'), meet(6, 10, -21, 'active'), meet(8, 10, -2), meet(9, 10, 3)]),
            })

            expect(fixture.componentInstance.upcomingSessions().map((item) => item.id)).toEqual([7, 9])
            expect(text(fixture.nativeElement.querySelector('app-next-night-card'))).toContain('Happening now')
        })

        it('says which games you are bringing to the next night', async () => {
            const fixture = await renderHome({
                ...oneGroup,
                userMeets: signal([meet(1, 10, 2, 'scheduled', [42, 43])]),
                userGames: signal([
                    { id: 42, title: 'Azul', titleTranslations: { en: 'Azul' } },
                    { id: 43, title: 'Wingspan', titleTranslations: { en: 'Wingspan' } },
                ]),
            })

            expect(text(fixture.nativeElement.querySelector('app-next-night-card'))).toContain('You’re bringing: Azul, Wingspan')
        })

        it('offers to plan straight into the group when nothing is planned', async () => {
            const fixture = await renderHome(oneGroup)
            const element = fixture.nativeElement as HTMLElement

            expect(text(element)).not.toContain('No game night planned')
            const plan = Array.from(element.querySelectorAll('a')).find((link) => link.textContent?.trim() === 'Plan a game night')
            expect(plan?.getAttribute('href')).toBe('/groups/10/sessions/new')
        })

        it('shows the group as one large card, with a small link for another group', async () => {
            const fixture = await renderHome(oneGroup)
            const element = fixture.nativeElement as HTMLElement

            // One group: nothing to sort or pin, and no actions repeated from the header.
            expect(element.querySelector('select')).toBeNull()
            expect(element.querySelector('button[aria-pressed]')).toBeNull()
            expect(element.querySelector('section[aria-labelledby="groups-heading"] a[href^="/play/log-session"]')).toBeNull()

            expect(element.querySelector('#groups-heading')?.textContent).toContain('Your group')
            expect(element.querySelectorAll('app-card-group')).toHaveLength(1)
            // Home's next night already says where the only group stands.
            expect(text(element.querySelector('app-card-group'))).not.toContain('No nights yet')
            expect(
                element.querySelector('#groups-heading')?.parentElement?.querySelector('a[href="/create-group"]')?.textContent,
            ).toContain('New group')
            expect(text(element)).not.toContain('Create another group')
        })

        it('invites recording a past night while there is no history', async () => {
            const fixture = await renderHome(oneGroup)
            const element = fixture.nativeElement as HTMLElement

            expect(text(element)).toContain('Nothing recorded yet')
            expect(element.querySelector('a[href="/play/log-session"]')).not.toBeNull()
        })

        // #256: no "Nothing recorded yet" until the history has loaded empty.
        it('does not say nothing is recorded while the history loads', async () => {
            const fixture = await renderHome(oneGroup, { userHistory: 'loading' })

            expect(text(fixture.nativeElement)).not.toContain('Nothing recorded yet')
            expect(fixture.nativeElement.querySelector('app-async')?.getAttribute('aria-busy')).toBe('true')
        })

        it('says the history could not load, with Retry, instead of nothing recorded', async () => {
            const fixture = await renderHome(oneGroup, { userHistory: 'error' })
            const dataService = TestBed.inject(DataService) as unknown as { refreshUserHistory: ReturnType<typeof vi.fn> }
            const failure = (fixture.nativeElement as HTMLElement).querySelector('[data-async="error"]')

            expect(text(fixture.nativeElement)).not.toContain('Nothing recorded yet')
            expect(text(failure)).toContain('Your recent game nights could not be loaded.')
            failure?.querySelector('button')?.click()
            expect(dataService.refreshUserHistory).toHaveBeenCalledTimes(1)
        })

        it('asks for games only once your shelf has loaded empty', async () => {
            const addGames = (fixture: { nativeElement: HTMLElement }) =>
                Array.from(fixture.nativeElement.querySelectorAll('a[href="/collection/browse"]')).some((link) =>
                    text(link).includes('Add the games you own'),
                )

            expect(addGames(await renderHome(oneGroup))).toBe(true)
            TestBed.resetTestingModule()
            expect(addGames(await renderHome(oneGroup, { userGames: 'loading' }))).toBe(false)
            TestBed.resetTestingModule()
            expect(addGames(await renderHome(oneGroup, { userGames: 'error' }))).toBe(false)
        })

        it('links to your own page, across all your groups', async () => {
            const fixture = await renderHome({
                ...oneGroup,
                userGames: signal([{ id: 1, titleTranslations: { en: 'Azul' } }]),
            })
            const profile = (fixture.nativeElement as HTMLElement).querySelector('a[href="/you"]')

            expect(text(profile)).toContain('1 game · 0 nights played')
            expect(text(profile)).toContain('Your page')
        })

        it('counts every night you played, not only the latest ones loaded (#252)', async () => {
            const fixture = await renderHome({
                ...oneGroup,
                userHistorySummary: signal({ nights: 42, gamesPlayed: 0, uniqueGames: 0, people: 0, mostPlayed: null, myMostPlayed: [] }),
            })

            expect(text((fixture.nativeElement as HTMLElement).querySelector('a[href="/you"]'))).toContain('0 games · 42 nights played')
        })

        it('leaves your games out of your page link until they have loaded (#256)', async () => {
            for (const status of ['loading', 'error'] as const) {
                TestBed.resetTestingModule()
                const fixture = await renderHome(oneGroup, { userGames: status })
                const profile = text((fixture.nativeElement as HTMLElement).querySelector('a[href="/you"]'))

                expect(profile).not.toMatch(/\d+ games?/)
                expect(profile).toContain('0 nights played')
                expect(profile).not.toContain('·')
            }
        })

        it('leaves the nights out until they are counted, never saying 0', async () => {
            const fixture = await renderHome({ ...oneGroup, userHistorySummary: signal(null) })
            const profile = text((fixture.nativeElement as HTMLElement).querySelector('a[href="/you"]'))

            expect(profile).toContain('0 games')
            expect(profile).not.toContain('nights played')
        })
    })

    describe('with several groups', () => {
        // Each stacked group is one list item holding its card; the cards hold lists of their own.
        const groupItems = (element: HTMLElement) =>
            Array.from(element.querySelectorAll('section[aria-labelledby="groups-heading"] > ul > li'))

        it('stacks a full card per group: a night under way, then the soonest planned, then the most recently played', async () => {
            const fixture = await renderHome({
                userGroups: signal([group(1, 'Quiet'), group(2, 'Played'), group(3, 'Planned'), group(4, 'Live'), group(5, 'Later')]),
                userMeets: signal([meet(1, 2, -30, 'completed'), meet(2, 3, 1), meet(3, 4, 0, 'active'), meet(4, 5, 6)]),
            })
            const element = fixture.nativeElement as HTMLElement

            expect(element.querySelector('#groups-heading')?.textContent).toContain('Your groups')
            const items = groupItems(element)
            expect(items.map((item) => item.querySelectorAll('app-card-group').length)).toEqual([1, 1, 1, 1, 1])
            expect(items.map((item) => item.querySelector('h3')?.textContent?.trim())).toEqual([
                'Live',
                'Planned',
                'Later',
                'Played',
                'Quiet',
            ])
            const rows = items.map((item) => text(item))
            expect(rows[0]).toContain('Happening now')
            expect(rows[1]).toContain('Tomorrow')
            expect(rows[3]).toContain('Last:')
            expect(rows[4]).toContain('No nights yet')
            // Every card keeps its shortcuts, as with one group.
            expect(items.map((item) => item.querySelectorAll('nav a').length)).toEqual([3, 3, 3, 3, 3])
            expect(items[0]?.querySelector('nav a')?.getAttribute('href')).toBe('/play/recommendations?groupId=4')
            // No recording actions repeated per card, and no sort control.
            expect(element.querySelector('section[aria-labelledby="groups-heading"] a[href^="/play/log-session"]')).toBeNull()
            expect(element.querySelector('select')).toBeNull()
        })

        it('puts pinned groups first, in the order pinned, with a pin on each card', async () => {
            const fixture = await renderHome({
                userGroups: signal([group(1, 'Quiet'), group(2, 'Played'), group(3, 'Planned')]),
                userMeets: signal([meet(1, 2, -30, 'completed'), meet(2, 3, 1)]),
            })
            fixture.componentInstance.home.preferences.set({ pinnedGroupIds: [1, 2], groupOrder: 'recent', dismissedRatingGameIds: [] })
            fixture.detectChanges()
            const element = fixture.nativeElement as HTMLElement
            const items = groupItems(element)

            expect(items.map((item) => item.querySelector('h3')?.textContent?.trim())).toEqual(['Quiet', 'Played', 'Planned'])
            const pins = items.map((item) => item.querySelector('button[aria-pressed]'))
            expect(pins.map((pin) => pin?.getAttribute('aria-pressed'))).toEqual(['true', 'true', 'false'])
            expect(pins[2]?.getAttribute('aria-label')).toBe('Pin Planned to the top')
        })

        it('pins the group whose card was tapped', async () => {
            const fixture = await renderHome({ userGroups: signal([group(1, 'One'), group(2, 'Two')]) })
            fixture.componentInstance.home.preferences.set({ pinnedGroupIds: [], groupOrder: 'recent', dismissedRatingGameIds: [] })
            const togglePin = vi.spyOn(fixture.componentInstance.home, 'togglePin').mockImplementation(() => {})
            fixture.detectChanges()

            const pin = (fixture.nativeElement as HTMLElement).querySelector('button[aria-label="Pin Two to the top"]') as HTMLButtonElement
            expect(pin.disabled).toBe(false)
            pin.click()

            expect(togglePin).toHaveBeenCalledWith(2)
        })

        it('asks which group to plan in', async () => {
            const fixture = await renderHome({ userGroups: signal([group(1, 'One'), group(2, 'Two')]) })
            const plan = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('a')).find(
                (link) => link.textContent?.trim() === 'Plan a game night',
            )

            expect(plan?.getAttribute('href')).toBe('/play/upcoming-sessions?plan=1')
        })
    })

    describe('recently played', () => {
        const groups = { userGroups: signal([group(10, 'Friday crew')]) }

        it('counts each person once', async () => {
            const person = (id: number) => ({ id, displayName: `P${id}`, avatar: null })
            const fixture = await renderHome({
                ...groups,
                userHistory: signal([
                    {
                        meetData: meet(7, 10, -3, 'completed'),
                        attendedBy: [{ id: 1 }, { id: 2 }],
                        // Members also have group-person entries, plus one placeholder.
                        attendedByPeople: [person(1), person(2), person(3)],
                        gamesPlayed: [{ gameData: { titleTranslations: { en: 'Root', es: 'Root' }, imageUrl: '' }, playedBy: [] }],
                    },
                ]),
            })

            expect(text(fixture.nativeElement)).toContain('Root')
            expect(text(fixture.nativeElement)).toContain('3 people')
        })

        it('counts a session recorded only with group people, and members recorded both ways once', async () => {
            const person = (id: number, accountId: number | null) => ({ id, displayName: `P${id}`, avatar: null, accountId })
            const fixture = await renderHome({
                ...groups,
                userHistory: signal([
                    {
                        meetData: meet(7, 10, -3, 'completed'),
                        // Accounts 1 and 2 are also listed as their linked group people 11 and 12.
                        attendedBy: [{ id: 1 }, { id: 2 }],
                        attendedByPeople: [person(11, 1), person(12, 2), person(13, null)],
                        gamesPlayed: [{ gameData: { titleTranslations: { en: 'Root', es: 'Root' }, imageUrl: '' }, playedBy: [] }],
                    },
                    {
                        meetData: meet(8, 10, -2, 'completed'),
                        // Recorded with the wizard: group people only.
                        attendedBy: [],
                        attendedByPeople: [person(11, 1), person(13, null)],
                        gamesPlayed: [{ gameData: { titleTranslations: { en: 'Azul', es: 'Azul' }, imageUrl: '' }, playedBy: [] }],
                    },
                ]),
            })

            expect(text(fixture.nativeElement)).toContain('3 people')
            expect(text(fixture.nativeElement)).toContain('2 people')
        })

        it('offers to rate the games you played there and have not rated, under the night', async () => {
            const game = (id: number, title: string) => ({ id, titleTranslations: { en: title, es: title }, imageUrl: '' })
            const fixture = await renderHome({
                ...groups,
                userReviews: signal([{ gameId: 2, review: 8 }]),
                userHistory: signal([
                    {
                        meetData: meet(7, 10, -3, 'completed'),
                        attendedBy: [{ id: 1 }],
                        attendedByPeople: [],
                        gamesPlayed: [
                            { gameData: game(1, 'Root'), playedBy: [{ id: 1 }], playedByPeople: [] },
                            { gameData: game(2, 'Azul'), playedBy: [{ id: 1 }], playedByPeople: [] },
                            { gameData: game(3, 'Cascadia'), playedBy: [{ id: 2 }], playedByPeople: [] },
                        ],
                    },
                ]),
            })
            const prompts = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('app-rating-follow-up li')).map(text)

            // Azul is rated already; Cascadia was played by someone else.
            expect(prompts).toHaveLength(1)
            expect(prompts[0]).toContain('Rate Root')
        })

        // #256: unknown ratings are not "not rated".
        for (const status of ['loading', 'error'] as const) {
            it(`offers no rating while your ratings are ${status === 'loading' ? 'loading' : 'unavailable'}`, async () => {
                const fixture = await renderHome(
                    {
                        ...groups,
                        userHistory: signal([
                            {
                                meetData: meet(7, 10, -3, 'completed'),
                                attendedBy: [{ id: 1 }],
                                attendedByPeople: [],
                                gamesPlayed: [
                                    {
                                        gameData: { id: 1, titleTranslations: { en: 'Root', es: 'Root' }, imageUrl: '' },
                                        playedBy: [{ id: 1 }],
                                        playedByPeople: [],
                                    },
                                ],
                            },
                        ]),
                    },
                    { userReviews: status },
                )

                expect(text(fixture.nativeElement)).toContain('Root')
                expect((fixture.nativeElement as HTMLElement).querySelectorAll('app-rating-follow-up li')).toHaveLength(0)
            })
        }
    })

    // #261: Home shows once your groups, invitations and game nights are known, so no block arrives later and pushes it down.
    describe('while it loads', () => {
        const withGroup = () => ({ userGroups: signal([group(1, 'Friday Night')]), userMeets: signal([meet(10, 1, 2)]) })

        for (const list of ['userGroups', 'userInvitations', 'userMeets'] as const) {
            it(`holds the page in its shape while ${list} load for the first time`, async () => {
                const fixture = await renderHome(withGroup(), { [list]: 'loading' })
                const element = fixture.nativeElement as HTMLElement

                expect(element.querySelector('[data-testid="home-skeleton"]')).not.toBeNull()
                expect(element.querySelectorAll('[data-testid="group-card-skeleton"]')).toHaveLength(2)
                expect(element.querySelector('[data-testid="home-actions-skeleton"]')).not.toBeNull()
                expect(text(element)).toContain('Loading your groups')
                expect(text(element)).not.toContain('Next game night')
                expect(text(element)).not.toContain('Plan a game night')
                expect(text(element)).not.toContain('Create your first group')
            })
        }

        it('keeps the page while a list refreshes', async () => {
            const fixture = await renderHome(withGroup(), {
                userGroups: 'refreshing',
                userInvitations: 'refreshing',
                userMeets: 'refreshing',
            })
            const element = fixture.nativeElement as HTMLElement

            expect(element.querySelector('[data-testid="home-skeleton"]')).toBeNull()
            expect(text(element)).toContain('Friday Night')
            expect(text(element)).toContain('Next game night')
        })

        it('keeps a new account on its first steps while its groups refresh', async () => {
            const fixture = await renderHome({}, { userGroups: 'refreshing' })

            expect(text(fixture.nativeElement)).toContain('Create your first group')
        })

        it('shows the page with the invitations error once they fail', async () => {
            const fixture = await renderHome(withGroup(), { userInvitations: 'error' })
            const element = fixture.nativeElement as HTMLElement

            expect(element.querySelector('[data-testid="home-skeleton"]')).toBeNull()
            expect(text(element)).toContain('Invitations are temporarily unavailable')
            expect(text(element)).toContain('Friday Night')
        })
    })
})
