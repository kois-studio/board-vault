import { Location } from '@angular/common'
import { type Signal, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideRouter, Router } from '@angular/router'
import { RouterTestingHarness } from '@angular/router/testing'
import { isObservable, type Observable, of, Subject, throwError } from 'rxjs'
import { Api } from '../../../api/api'
import type { HistoryPageOptions } from '../../../api/api.types'
import type { ResourceStatus } from '../../../core/async/resource-state'
import { withStates } from '../../../core/async/resource-state.testing'
import { DataService } from '../../../core/services/data.service'
import { HistoryPageComponent } from './history-page.component'

type Page = { entries: Array<unknown>; hasMore: boolean }
type PlayedGame = { id: number; title: string; titleTranslations: Record<string, string> }
const summaryOf = (nights: number, more: Partial<Record<string, unknown>> = {}) => ({
    nights,
    gamesPlayed: 0,
    uniqueGames: 0,
    people: 0,
    mostPlayed: null,
    myMostPlayed: [],
    ...more,
})

/** History reads its own pages and totals from the server (#252); the fake answers them. */
async function setup({
    history = (): Observable<Page> => of({ entries: [], hasMore: false }),
    summary = (): Observable<unknown> => of(summaryOf(0)),
    groups = [{ id: 7, name: 'Friday Crew' }],
    groupId,
    gameId,
    playedGames = [],
    groupsStatus = 'ready',
}: {
    history?: (userId: number, options: HistoryPageOptions) => Observable<Page>
    summary?: (userId: number, filters: { groupId?: number; gameId?: number }) => Observable<unknown>
    groups?: Array<{ id: number; name: string }>
    groupId?: string
    gameId?: string
    playedGames?: Array<PlayedGame> | Observable<Array<PlayedGame>>
    groupsStatus?: ResourceStatus | Signal<ResourceStatus>
}) {
    const api = {
        getUserGamesHistory: vi.fn(history),
        getUserHistorySummary: vi.fn(summary),
        getUserPlayedGames: vi.fn(() => (isObservable(playedGames) ? playedGames : of(playedGames))),
    }
    const dataService = {
        currentUser: signal<{ id: number; displayName?: string }>({ id: 1 }),
        userGroups: signal(groups),
        userHistoryRevision: signal(0),
    }
    await TestBed.configureTestingModule({
        imports: [HistoryPageComponent],
        providers: [
            { provide: Api, useValue: api },
            { provide: DataService, useValue: withStates(dataService, { userGroups: groupsStatus }) },
            provideRouter([{ path: 'play/history', component: HistoryPageComponent }]),
        ],
    }).compileComponents()

    // The filters live in the address, so the page is opened at one.
    const router = TestBed.inject(Router)
    router.setUpLocationChangeListener()
    const harness = await RouterTestingHarness.create()
    const queryParams = { ...(groupId ? { groupId } : {}), ...(gameId ? { gameId } : {}) }
    const component = await harness.navigateByUrl(
        router.serializeUrl(router.createUrlTree(['/play/history'], { queryParams })),
        HistoryPageComponent,
    )
    return { fixture: harness.fixture, component, element: harness.routeNativeElement as HTMLElement, api, dataService, harness }
}

const night = (id: number, date: string, more: Record<string, unknown> = {}) => ({
    meetData: { id, groupId: 7, meetDate: date, timezone: 'Europe/Madrid', notes: null },
    attendedBy: [],
    gamesPlayed: [],
    ...more,
})

describe('HistoryPageComponent shared-memory summaries', () => {
    it('shows one group’s nights with the totals the server counted for that group', async () => {
        const { fixture, component, element, api, harness } = await setup({
            groupId: '7',
            groups: [
                { id: 7, name: 'Friday Crew' },
                { id: 8, name: 'Sunday Crew' },
            ],
            history: () =>
                of({
                    entries: [
                        night(11, '2026-09-05T19:00:00.000Z', {
                            attendedBy: [{ id: 1, displayName: 'Ana', username: 'ana' }],
                            gamesPlayed: [
                                {
                                    gameData: { id: 42, title: 'Cascadia', titleTranslations: { en: 'Cascadia' } },
                                    playedBy: [{ id: 4, displayName: 'Dee', username: 'dee' }],
                                },
                            ],
                        }),
                        night(10, '2026-08-29T19:00:00.000Z'),
                    ],
                    hasMore: false,
                }),
            summary: () =>
                of(
                    summaryOf(2, {
                        gamesPlayed: 3,
                        uniqueGames: 2,
                        people: 3,
                        mostPlayed: { game: { id: 42, title: 'Cascadia', titleTranslations: { en: 'Cascadia' } }, nights: 2 },
                    }),
                ),
        })

        expect(api.getUserGamesHistory).toHaveBeenCalledWith(1, { groupId: 7, before: undefined, limit: 20 })
        expect(api.getUserHistorySummary).toHaveBeenCalledWith(1, { groupId: 7 })
        expect(component.historySummary()).toEqual({
            sessions: 2,
            gamesPlayed: 3,
            uniqueGames: 2,
            people: 3,
            mostPlayed: { title: 'Cascadia', count: 2 },
        })
        expect(component.mostPlayedSummary()).toBe('Cascadia · 2 sessions')
        expect(element.querySelectorAll('dd')[0]?.textContent).toBe('2')
        expect(component.getPlayedBySummary([{ displayName: 'Dee', username: 'dee' }])).toBe('Dee')
        expect(element.textContent).toContain('What should this group play next?')
        expect(component.visibleMonths().map((month) => month.label)).toEqual(['September 2026', 'August 2026'])
        expect((element.querySelector('#history-group-filter') as HTMLSelectElement).value).toBe('7')
        expect(component.getGameInitials('Cascadia')).toBe('C')

        await harness.navigateByUrl('/play/history?groupId=999')
        fixture.detectChanges()

        expect(component.isUnknownGroupFilter()).toBe(true)
        expect(element.textContent).toContain('That group is not available')
        expect(element.textContent).not.toContain('has no recorded sessions yet')
    })

    it('marks the group’s nights you neither came to nor played in (#373)', async () => {
        const { element } = await setup({
            groupId: '7',
            history: () =>
                of({
                    entries: [
                        // Recorded by you for others: you are on neither list.
                        night(12, '2026-11-28T11:00:00.000Z', {
                            attendedBy: [{ id: 5, displayName: 'Bruno', username: 'brr1' }],
                            attendedByPeople: [{ id: 8, accountId: null, displayName: 'Mirian' }],
                        }),
                        // You played without being on the list (an older recording).
                        night(11, '2026-11-21T11:00:00.000Z', {
                            gamesPlayed: [
                                {
                                    gameData: { id: 42, title: 'Cascadia', titleTranslations: { en: 'Cascadia' } },
                                    playedBy: [{ id: 1, displayName: 'Ana', username: 'ana' }],
                                },
                            ],
                        }),
                        // You came as your linked group person.
                        night(10, '2026-11-14T11:00:00.000Z', { attendedByPeople: [{ id: 3, accountId: 1, displayName: 'Ana' }] }),
                    ],
                    hasMore: false,
                }),
            summary: () => of(summaryOf(3)),
        })

        const cards = [...element.querySelectorAll('app-history-entry')].map((card) => card.textContent ?? '')
        expect(cards.map((text) => text.includes('You weren’t there'))).toEqual([true, false, false])
    })

    it('keeps the list when the totals do not load, leaving the numbers out', async () => {
        const { component, element } = await setup({
            history: () => of({ entries: [night(1, '2026-09-05T19:00:00.000Z')], hasMore: false }),
            summary: () => throwError(() => new Error('offline')),
        })

        expect(element.querySelectorAll('article').length).toBe(1)
        expect(component.historySummary()).toBeNull()
        expect(element.querySelector('dl')).toBeNull()
    })

    it('keeps long unbroken player names and notes inside the session card', async () => {
        const longName = '⸻'.repeat(20)
        const longNote = `Hicieron ${'trahgioubneriog'.repeat(20)} y más.`
        const { element } = await setup({
            history: () =>
                of({
                    entries: [
                        night(11, '2026-09-05T19:00:00.000Z', {
                            meetData: {
                                id: 11,
                                groupId: 7,
                                meetDate: '2026-09-05T19:00:00.000Z',
                                timezone: 'Europe/Madrid',
                                notes: longNote,
                            },
                            attendedBy: [{ id: 5, displayName: longName, username: 'long-name' }],
                            gamesPlayed: [
                                {
                                    gameData: { id: 42, title: 'Cascadia', titleTranslations: { en: 'Cascadia' } },
                                    playedBy: [{ id: 5, displayName: longName, username: 'long-name' }],
                                },
                            ],
                        }),
                    ],
                    hasMore: false,
                }),
        })

        // Who played is a row of faces (#390); screen readers hear the names, and each face's tooltip is the name.
        const faces = element.querySelector('article li app-people-faces') as HTMLElement
        expect(faces.querySelector('.sr-only')?.textContent).toBe(`Played by ${longName}`)
        expect(faces.querySelector(`[title="${longName}"]`)).not.toBeNull()

        const attendees = [...element.querySelectorAll('article p')].find((paragraph) =>
            paragraph.textContent?.startsWith('With'),
        ) as HTMLParagraphElement
        expect(attendees.classList).toContain('wrap-anywhere')
        expect(attendees.parentElement?.classList).toContain('min-w-0')

        const note = [...element.querySelectorAll('article p')].find((paragraph) =>
            paragraph.textContent?.includes('Hicieron'),
        ) as HTMLParagraphElement
        expect(note.textContent).toContain(longNote)
        expect(note.classList).toContain('wrap-anywhere')
    })
})

describe('HistoryPageComponent sessions recorded with group people', () => {
    it('shows the attendees and players of a session recorded only with group people', async () => {
        const avatar = { backgroundColor: '#EF4444', iconName: null, emoji: '😎', type: 'emoji' as const, initials: '' }
        const people = [
            { id: 3, displayName: 'bloddsword', avatar, accountId: 6 },
            { id: 1, displayName: 'David M. Fajardo', avatar: null, accountId: 1 },
            { id: 9, displayName: 'Guest', avatar: null, accountId: null },
        ]
        const { element } = await setup({
            groups: [{ id: 7, name: 'DuckDevs TestGroup' }],
            history: () =>
                of({
                    entries: [
                        night(58, '2026-10-01T10:00:00.000Z', {
                            attendedByPeople: people,
                            gamesPlayed: [
                                {
                                    gameData: { id: 42, title: 'Casting Shadows', titleTranslations: { en: 'Casting Shadows' } },
                                    playedBy: [],
                                    playedByPeople: people,
                                },
                            ],
                        }),
                    ],
                    hasMore: false,
                }),
        })
        const text = element.textContent as string

        expect(text).not.toContain('Attendance not recorded')
        expect(text).not.toContain('Players not recorded')
        expect(text).toContain('With bloddsword, David M. Fajardo, Guest')
        expect(element.querySelector('article li app-people-faces .sr-only')?.textContent).toBe(
            'Played by bloddsword, David M. Fajardo, Guest',
        )
        // Three faces for who came and three for who played: two from accounts, and the guest without one gets initials.
        const avatars = [...element.querySelectorAll('app-image-profile')] as Array<HTMLElement>
        expect(avatars.length).toBe(6)
        expect(avatars[2]?.textContent).toContain('G')
    })
})

describe('HistoryPageComponent game filter (#392)', () => {
    it('reads only the nights with the game from the link, and offers the games you played by title', async () => {
        const { api, element } = await setup({
            groupId: '7',
            gameId: '42',
            playedGames: [
                { id: 50, title: 'Root', titleTranslations: { en: 'Root' } },
                { id: 42, title: 'Cascadia', titleTranslations: { en: 'Cascadia' } },
            ],
        })

        expect(api.getUserGamesHistory).toHaveBeenCalledWith(1, { groupId: 7, gameId: 42, before: undefined, limit: 20 })
        expect(api.getUserHistorySummary).toHaveBeenCalledWith(1, { groupId: 7, gameId: 42 })
        const options = [...element.querySelectorAll('#history-game-filter option')].map((option) => option.textContent?.trim())
        expect(options).toEqual(['All games', 'Cascadia', 'Root'])
    })
})

describe('HistoryPageComponent while its parts load', () => {
    const played = night(11, '2026-09-05T19:00:00.000Z', {
        gamesPlayed: [{ gameData: { id: 42, title: 'Cascadia', titleTranslations: { en: 'Cascadia' } }, playedBy: [] }],
    })
    const cascadia = { id: 42, title: 'Cascadia', titleTranslations: { en: 'Cascadia' } }
    const counts = (element: HTMLElement) => [...element.querySelectorAll('dl dd')].map((dd) => dd.textContent?.trim())

    it('keeps the place of the numbers and the most played game until the totals come', async () => {
        const totals = new Subject<unknown>()
        const { fixture, element } = await setup({ history: () => of({ entries: [played], hasMore: false }), summary: () => totals })

        // The labels, a bar for each number, and nothing that reads as "0".
        expect(element.querySelectorAll('dl dt')).toHaveLength(4)
        expect(element.querySelectorAll('[data-testid="history-count-placeholder"]')).toHaveLength(4)
        expect(counts(element)).toEqual(['Loading…', 'Loading…', 'Loading…', 'Loading…'])
        expect(element.querySelector('[data-testid="most-played-placeholder"]')).not.toBeNull()

        totals.next(summaryOf(1, { gamesPlayed: 1, uniqueGames: 1, people: 2, mostPlayed: { game: cascadia, nights: 1 } }))
        fixture.detectChanges()

        expect(counts(element)).toEqual(['1', '1', '1', '2'])
        expect(element.querySelector('[data-testid="history-count-placeholder"], [data-testid="most-played-placeholder"]')).toBeNull()
        expect(element.textContent).toContain('Most played: Cascadia · 1 session')
    })

    it('leaves the numbers and the most played line out when the totals do not load', async () => {
        const totals = new Subject<unknown>()
        const { fixture, element } = await setup({ history: () => of({ entries: [played], hasMore: false }), summary: () => totals })

        totals.error(new Error('offline'))
        fixture.detectChanges()

        expect(element.querySelector('dl')).toBeNull()
        expect(element.querySelector('[data-testid="most-played-placeholder"]')).toBeNull()
        expect(element.querySelectorAll('article')).toHaveLength(1)
    })

    it('keeps the Game filter’s place, disabled, until the games you played come', async () => {
        const games = new Subject<Array<PlayedGame>>()
        const { fixture, element } = await setup({ history: () => of({ entries: [played], hasMore: false }), playedGames: games })
        const filter = () => element.querySelector<HTMLSelectElement>('#history-game-filter')

        expect(filter()?.disabled).toBe(true)

        games.next([cascadia, { id: 50, title: 'Root', titleTranslations: { en: 'Root' } }])
        fixture.detectChanges()
        expect(filter()?.disabled).toBe(false)
        expect([...(filter()?.options ?? [])].map((option) => option.textContent?.trim())).toEqual(['All games', 'Cascadia', 'Root'])
    })

    it('drops the Game filter when there is only one game to choose', async () => {
        const games = new Subject<Array<PlayedGame>>()
        const { fixture, element } = await setup({ history: () => of({ entries: [played], hasMore: false }), playedGames: games })

        games.next([cascadia])
        fixture.detectChanges()
        expect(element.querySelector('#history-game-filter')).toBeNull()
    })

    it('lets a game from a link be cleared while the games still load, and drops the filter if they fail', async () => {
        const games = new Subject<Array<PlayedGame>>()
        const linked = await setup({ history: () => of({ entries: [played], hasMore: false }), gameId: '42', playedGames: games })
        expect(linked.element.querySelector<HTMLSelectElement>('#history-game-filter')?.disabled).toBe(false)

        TestBed.resetTestingModule()
        const failing = new Subject<Array<PlayedGame>>()
        const { fixture, element, component } = await setup({
            history: () => of({ entries: [played], hasMore: false }),
            playedGames: failing,
        })
        failing.error(new Error('offline'))
        fixture.detectChanges()
        expect(component.playedGamesLoading()).toBe(false)
        expect(element.querySelector('#history-game-filter')).toBeNull()
    })

    it('keeps the Group filter’s place, disabled, while your groups load for the first time', async () => {
        const status = signal<ResourceStatus>('loading')
        const { fixture, element, dataService } = await setup({
            history: () => of({ entries: [played], hasMore: false }),
            groups: [],
            groupsStatus: status,
        })
        const filter = () => element.querySelector<HTMLSelectElement>('#history-group-filter')
        expect(filter()?.disabled).toBe(true)

        dataService.userGroups.set([
            { id: 7, name: 'Friday Crew' },
            { id: 8, name: 'Sunday Crew' },
        ])
        status.set('ready')
        fixture.detectChanges()
        expect(filter()?.disabled).toBe(false)

        // A refresh keeps the list it has, so one group shows no filter, then or after.
        dataService.userGroups.set([{ id: 7, name: 'Friday Crew' }])
        status.set('refreshing')
        fixture.detectChanges()
        expect(filter()).toBeNull()
    })

    it('reads the totals again for another filter and keeps their place until the new ones come', async () => {
        const answers: Array<Subject<unknown>> = []
        const { fixture, element, component } = await setup({
            history: () => of({ entries: [played], hasMore: false }),
            groups: [
                { id: 7, name: 'Friday Crew' },
                { id: 8, name: 'Sunday Crew' },
            ],
            summary: () => {
                const answer = new Subject<unknown>()
                answers.push(answer)
                return answer
            },
        })
        const select = element.querySelector<HTMLSelectElement>('#history-group-filter')
        if (!select) throw new Error('no group filter')
        select.value = '8'
        select.dispatchEvent(new Event('change'))
        await fixture.whenStable()
        fixture.detectChanges()

        // The answer for the old filter comes late and is ignored.
        answers[0]?.next(summaryOf(9))
        fixture.detectChanges()
        expect(component.summaryLoading()).toBe(true)
        expect(element.querySelectorAll('[data-testid="history-count-placeholder"]')).toHaveLength(4)

        answers[1]?.next(summaryOf(2))
        fixture.detectChanges()
        expect(component.summaryLoading()).toBe(false)
        expect(element.querySelector('dl dd')?.textContent?.trim()).toBe('2')
    })

    it('holds no Game filter for an empty history while the games load', async () => {
        const { element } = await setup({ playedGames: new Subject<Array<PlayedGame>>() })

        expect(element.querySelector('#history-game-filter')).toBeNull()
    })
})

describe('HistoryPageComponent long histories', () => {
    const nights = (from: number, count: number) =>
        Array.from({ length: count }, (_, index) =>
            night(from - index, new Date(Date.UTC(2026, 8, 28 - (100 - from + index), 18)).toISOString()),
        )
    const showOlder = (element: HTMLElement) =>
        [...element.querySelectorAll('button')].find((button) => button.textContent?.includes('older sessions'))

    it('reads twenty sessions at first and the older ones from the server on request (#252)', async () => {
        const { fixture, element, api } = await setup({
            history: (_userId, options) =>
                of(options.before === undefined ? { entries: nights(100, 20), hasMore: true } : { entries: nights(80, 3), hasMore: false }),
            summary: () => of(summaryOf(23)),
        })

        expect(element.querySelectorAll('article').length).toBe(20)
        expect(showOlder(element)?.textContent).toContain('Show older sessions (3)')

        showOlder(element)?.click()
        fixture.detectChanges()

        // The page after the last night shown, so nights that share a date are never skipped.
        expect(api.getUserGamesHistory).toHaveBeenLastCalledWith(1, { groupId: undefined, before: 81, limit: 20 })
        expect(element.querySelectorAll('article').length).toBe(23)
        expect(showOlder(element)).toBeUndefined()
    })

    it('still offers older sessions before the totals say how many', async () => {
        const { element } = await setup({
            history: () => of({ entries: nights(100, 20), hasMore: true }),
            summary: () => new Subject(),
        })

        expect(showOlder(element)?.textContent?.trim()).toBe('Show older sessions')
    })

    it('says when older sessions fail, keeps the ones shown, and tries again', async () => {
        let failOlder = true
        const { fixture, element, api } = await setup({
            history: (_userId, options) =>
                options.before === undefined
                    ? of({ entries: nights(100, 20), hasMore: true })
                    : failOlder
                      ? throwError(() => new Error('offline'))
                      : of({ entries: nights(80, 1), hasMore: false }),
            summary: () => of(summaryOf(21)),
        })

        showOlder(element)?.click()
        fixture.detectChanges()

        expect(element.textContent).toContain('Older sessions could not be loaded.')
        expect(element.querySelectorAll('article').length).toBe(20)

        failOlder = false
        ;[...element.querySelectorAll('button')].find((button) => button.textContent?.includes('Retry'))?.click()
        fixture.detectChanges()

        expect(api.getUserGamesHistory).toHaveBeenLastCalledWith(1, { groupId: undefined, before: 81, limit: 20 })
        expect(element.querySelectorAll('article').length).toBe(21)
        expect(element.textContent).not.toContain('could not be loaded')
    })

    it('says when the history fails and loads it again on Retry', async () => {
        let fail = true
        const { fixture, element } = await setup({
            history: () => (fail ? throwError(() => new Error('offline')) : of({ entries: nights(100, 1), hasMore: false })),
        })

        expect(element.textContent).toContain('History could not be loaded.')

        fail = false
        ;[...element.querySelectorAll('button')].find((button) => button.textContent?.includes('Retry'))?.click()
        fixture.detectChanges()

        expect(element.querySelectorAll('article').length).toBe(1)
    })

    it('starts over for another group, and a late answer for the old one never lands in the list', async () => {
        const late = new Subject<Page>()
        const { fixture, component, element, api } = await setup({
            groups: [
                { id: 7, name: 'Friday Crew' },
                { id: 8, name: 'Sunday Crew' },
            ],
            history: (_userId, options) => (options.groupId === 8 ? of({ entries: nights(50, 2), hasMore: false }) : late),
        })

        component.setGroupFilter({ target: { value: '8' } } as unknown as Event)
        await fixture.whenStable()
        fixture.detectChanges()
        late.next({ entries: nights(100, 20), hasMore: true })
        fixture.detectChanges()

        expect(api.getUserGamesHistory).toHaveBeenLastCalledWith(1, { groupId: 8, before: undefined, limit: 20 })
        expect(api.getUserHistorySummary).toHaveBeenLastCalledWith(1, { groupId: 8 })
        expect(TestBed.inject(Router).url).toBe('/play/history?groupId=8')
        expect(element.querySelectorAll('article').length).toBe(2)
    })

    it('goes back and forward through the filters, and drops them from a link to all of History', async () => {
        const { fixture, element, component, api, harness } = await setup({
            groups: [
                { id: 7, name: 'Friday Crew' },
                { id: 8, name: 'Sunday Crew' },
            ],
            playedGames: [
                { id: 42, title: 'Cascadia', titleTranslations: { en: 'Cascadia' } },
                { id: 43, title: 'Azul', titleTranslations: { en: 'Azul' } },
            ],
            history: (_userId, options) => of({ entries: nights(options.groupId ? 50 : 100, 2), hasMore: false }),
        })
        const location = TestBed.inject(Location)
        const settle = async () => {
            // The router answers Back and Forward in a task of its own.
            await new Promise((resolve) => setTimeout(resolve))
            await fixture.whenStable()
            fixture.detectChanges()
        }
        const choose = async (id: string, value: string) => {
            const select = element.querySelector<HTMLSelectElement>(id)
            if (!select) throw new Error(`no ${id}`)
            select.value = value
            select.dispatchEvent(new Event('change'))
            await settle()
        }
        const shown = () => ({
            group: element.querySelector<HTMLSelectElement>('#history-group-filter')?.value,
            game: element.querySelector<HTMLSelectElement>('#history-game-filter')?.value,
        })
        const lastRead = () => api.getUserGamesHistory.mock.lastCall?.[1]

        await choose('#history-group-filter', '8')
        await choose('#history-game-filter', '42')
        expect(shown()).toEqual({ group: '8', game: '42' })
        expect(api.getUserGamesHistory).toHaveBeenCalledTimes(3)

        location.back()
        await settle()
        expect(shown()).toEqual({ group: '8', game: '' })
        expect(lastRead()).toEqual({ groupId: 8, gameId: undefined, before: undefined, limit: 20 })
        expect(component.historyTitle()).toBe('Sunday Crew history')

        location.back()
        await settle()
        expect(shown()).toEqual({ group: '', game: '' })
        expect(lastRead()).toEqual({ groupId: undefined, gameId: undefined, before: undefined, limit: 20 })
        expect(component.historyTitle()).toBe('History')

        location.forward()
        await settle()
        expect(shown()).toEqual({ group: '8', game: '' })

        await harness.navigateByUrl('/play/history')
        await settle()
        expect(shown()).toEqual({ group: '', game: '' })
        // Once for each address, never twice for the same one.
        expect(api.getUserGamesHistory).toHaveBeenCalledTimes(7)
    })

    it('keeps saying which game is chosen when the group has no night with it, and offers all games', async () => {
        const catan = { id: 42, title: 'Catan', titleTranslations: { en: 'Catan' } }
        const { fixture, element, harness } = await setup({
            groups: [
                { id: 7, name: 'Friday Crew' },
                { id: 8, name: 'Sunday Crew' },
            ],
            playedGames: [
                { id: 43, title: 'Azul', titleTranslations: { en: 'Azul' } },
                { id: 44, title: 'Dixit', titleTranslations: { en: 'Dixit' } },
            ],
            history: (_userId, { groupId, gameId }) =>
                of({
                    entries:
                        groupId === 8 && gameId
                            ? []
                            : [night(1, '2026-09-05T19:00:00.000Z', { gamesPlayed: [{ gameData: catan, playedBy: [] }] })],
                    hasMore: false,
                }),
            groupId: '7',
            gameId: '42',
        })
        const chosen = () => element.querySelector<HTMLSelectElement>('#history-game-filter')?.selectedOptions[0]?.textContent?.trim()
        expect(chosen()).toBe('Catan')

        // Its title was on a night of the other group.
        await harness.navigateByUrl('/play/history?groupId=8&gameId=42')
        expect(chosen()).toBe('Catan')
        expect(element.textContent).toContain('No game nights with this game')
        expect(element.textContent).not.toContain('has no recorded sessions yet')

        // From a link, nothing says its title.
        await harness.navigateByUrl('/play/history?groupId=8&gameId=99')
        expect(chosen()).toBe('Selected game')

        const all = [...element.querySelectorAll('a')].find((link) => link.textContent?.trim() === 'Show all games')
        all?.click()
        await fixture.whenStable()
        fixture.detectChanges()
        expect(TestBed.inject(Router).url).toBe('/play/history?groupId=8')
        expect(chosen()).toBe('All games')
        expect(element.querySelectorAll('article').length).toBe(1)
    })

    it('reads the history again when it changes, as after recording a night', async () => {
        const { fixture, api, dataService } = await setup({})

        dataService.userHistoryRevision.set(1)
        fixture.detectChanges()

        expect(api.getUserGamesHistory).toHaveBeenCalledTimes(2)
        expect(api.getUserHistorySummary).toHaveBeenCalledTimes(2)
    })

    it('keeps the older sessions shown when you edit your profile', async () => {
        const { fixture, element, api, dataService } = await setup({
            history: (_userId, options) =>
                of(options.before === undefined ? { entries: nights(100, 20), hasMore: true } : { entries: nights(80, 3), hasMore: false }),
            summary: () => of(summaryOf(23)),
        })
        showOlder(element)?.click()
        fixture.detectChanges()

        dataService.currentUser.set({ id: 1, displayName: 'Ana B.' })
        fixture.detectChanges()

        expect(api.getUserGamesHistory).toHaveBeenCalledTimes(2)
        expect(element.querySelectorAll('article').length).toBe(23)
    })
})
