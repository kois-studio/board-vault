import { HttpErrorResponse } from '@angular/common/http'
import { signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router'
import { NEVER, type Observable, of, Subject, throwError } from 'rxjs'
import { Api } from '../../../api/api'
import type { GameCompleteType, GameViewType, HistoryPageOptions, HistoryRecordType, PublicUserType } from '../../../api/api.types'
import { ToastService } from '../../../components/toast/toast.service'
import { type ResourceStatus } from '../../../core/async/resource-state'
import { withStates } from '../../../core/async/resource-state.testing'
import { ConnectivityService } from '../../../core/services/connectivity.service'
import { DataService } from '../../../core/services/data.service'
import { ShelfEditionService } from '../../../core/services/shelf-edition.service'
import { GameViewPageComponent } from './game-view.component'

describe('GameViewPageComponent plays', () => {
    const avatar = (emoji: string): PublicUserType['avatar'] => ({
        backgroundColor: '#000000',
        iconName: null,
        emoji,
        type: 'emoji',
        initials: '',
    })
    const game = (id: number, title: string): GameCompleteType =>
        ({
            id,
            title,
            titleTranslations: { en: title, es: title },
            imageUrl: '',
            gameAvgDuration: 15,
            minPlayers: 2,
            maxPlayers: 6,
        }) as GameCompleteType
    const loveLetter = game(18, 'Love Letter')
    const ana: PublicUserType = { id: 1, username: 'ana', displayName: 'Ana', avatar: avatar('🚀') }
    const ben: PublicUserType = { id: 6, username: 'ben', displayName: 'Ben', avatar: avatar('😎') }

    const night = (id: number, meetDate: string, gamesPlayed: HistoryRecordType['gamesPlayed']): HistoryRecordType => ({
        meetData: {
            id,
            groupId: 7,
            createdBy: 1,
            meetDate,
            isConfirmed: true,
            status: 'completed',
            timezone: 'Europe/Madrid',
            notes: null,
        },
        attendedBy: [],
        gamesPlayed,
    })

    // Out of order, as history arrives; night 40 was recorded with group people only, and night 41 is another game.
    const history: Array<HistoryRecordType> = [
        night(31, '2026-07-31T17:00:00.000Z', [{ gameData: loveLetter, playedBy: [ana], playedByPeople: [] }]),
        night(10, '2026-06-12T17:00:00.000Z', [{ gameData: loveLetter, playedBy: [ben], playedByPeople: [] }]),
        night(40, '2026-10-02T10:00:00.000Z', [
            {
                gameData: loveLetter,
                playedBy: [],
                playedByPeople: [
                    { id: 3, displayName: 'bloddsword', avatar: avatar('😎'), accountId: 6 },
                    { id: 9, displayName: 'Guest', avatar: null, accountId: null },
                ],
            },
        ]),
        night(12, '2026-07-12T17:00:00.000Z', [{ gameData: loveLetter, playedBy: [ana], playedByPeople: [] }]),
        night(22, '2026-07-22T17:00:00.000Z', [{ gameData: loveLetter, playedBy: [ana], playedByPeople: [] }]),
        night(41, '2026-10-03T10:00:00.000Z', [{ gameData: game(5, 'Azul'), playedBy: [ana], playedByPeople: [] }]),
        night(2, '2026-08-02T17:00:00.000Z', [
            {
                gameData: loveLetter,
                // Ben both ways, plus five more: six players once each.
                playedBy: [ana, ben],
                playedByPeople: [
                    { id: 3, displayName: 'bloddsword', avatar: avatar('😎'), accountId: 6 },
                    { id: 9, displayName: 'Guest', avatar: null, accountId: null },
                    { id: 10, displayName: 'Nora', avatar: null, accountId: null },
                    { id: 11, displayName: 'Pablo', avatar: null, accountId: null },
                    { id: 12, displayName: 'Lu', avatar: null, accountId: null },
                ],
            },
        ]),
        night(8, '2026-08-22T17:00:00.000Z', [{ gameData: loveLetter, playedBy: [ana], playedByPeople: [] }]),
    ]

    const view: GameViewType = {
        gameData: loveLetter,
        ownedGameData: null,
        editions: [],
        tags: [],
        wishlistedGameData: null,
        ratingData: { userRating: null, avgGroupsRating: null, avgGlobalRating: null },
        similarGames: [],
    }

    /** The server: the nights with the game, newest first, a page after the night given as `before` (#252). */
    const serverHistory = (_userId: number, options: HistoryPageOptions) => {
        const played = history
            .filter((record) => record.gamesPlayed.some((game) => game.gameData.id === options.gameId))
            .sort((a, b) => new Date(b.meetData.meetDate).getTime() - new Date(a.meetData.meetDate).getTime())
        const start = options.before === undefined ? 0 : played.findIndex((record) => record.meetData.id === options.before) + 1
        const limit = options.limit ?? 20
        return of({ entries: played.slice(start, start + limit), hasMore: start + limit < played.length })
    }
    const nightsWithGame = (_userId: number, filters: { gameId?: number }): Observable<unknown> =>
        of({
            nights: history.filter((record) => record.gamesPlayed.some((game) => game.gameData.id === filters.gameId)).length,
            gamesPlayed: 0,
            uniqueGames: 0,
            people: 0,
            mostPlayed: null,
            myMostPlayed: [],
        })

    const setup = async (
        getGameView = vi.fn().mockReturnValue(of(view)),
        beforeCreate = () => {},
        {
            getUserGamesHistory = vi.fn(serverHistory),
            getUserHistorySummary = vi.fn(nightsWithGame),
            groupsStatus = 'ready' as ResourceStatus,
            setOwnedEdition = vi.fn((): Observable<unknown> => of({ success: true })),
        } = {},
    ) => {
        const toast = { success: vi.fn(), error: vi.fn() }
        const refreshUserGames = vi.fn()
        const addGameToUserCollection = vi.fn((): Observable<unknown> => of({ success: true }))
        const removeGameFromUserCollection = vi.fn((): Observable<unknown> => of({ success: true }))
        const patchGameOwnership = vi.fn((): Observable<unknown> => of({}))
        const ownershipApi = { addGameToUserCollection, removeGameFromUserCollection, patchGameOwnership }
        const userHistoryRevision = signal(0)
        const refreshUserGroups = vi.fn()
        await TestBed.configureTestingModule({
            imports: [GameViewPageComponent],
            providers: [
                provideRouter([]),
                {
                    provide: Api,
                    useValue: { getGameView, getUserGamesHistory, getUserHistorySummary, setOwnedEdition, ...ownershipApi },
                },
                {
                    provide: ActivatedRoute,
                    useValue: {
                        paramMap: of(convertToParamMap({ gameId: '18' })),
                        snapshot: { paramMap: convertToParamMap({ gameId: '18' }) },
                    },
                },
                {
                    provide: DataService,
                    useValue: withStates(
                        {
                            currentUser: signal({ id: 1 }),
                            userGroups: signal([{ id: 7, name: 'DuckDevs', members: [], placeholders: [] }]),
                            userHistoryRevision,
                            userGames: signal([]),
                            userWishlist: signal([]),
                            refreshUserGroups,
                            refreshUserGames,
                            refreshUserWishlist: vi.fn(),
                        },
                        { userGroups: groupsStatus },
                    ),
                },
                { provide: ToastService, useValue: toast },
            ],
        }).compileComponents()

        beforeCreate()
        const fixture = TestBed.createComponent(GameViewPageComponent)
        fixture.detectChanges()
        await fixture.whenStable()
        fixture.detectChanges()
        return {
            fixture,
            toast,
            component: fixture.componentInstance,
            element: fixture.nativeElement as HTMLElement,
            getUserGamesHistory,
            getUserHistorySummary,
            userHistoryRevision,
            refreshUserGroups,
            refreshUserGames,
            setOwnedEdition,
            ...ownershipApi,
        }
    }

    const listedNights = (element: HTMLElement) =>
        [...element.querySelectorAll('#game-plays a')].map((link) => Number(link.getAttribute('href')?.split('/').pop()))

    // #256: "nobody owns it" only once your groups have loaded.
    it('names the language of a title in neither the reader’s language nor English, and of each other title', async () => {
        const afrikanTahti = {
            ...game(18, 'Afrikan tähti'),
            titleLanguage: 'fi',
            titleTranslations: { fi: 'Afrikan tähti', de: 'Der Stern von Afrika' },
        } as GameCompleteType
        const { element } = await setup(vi.fn().mockReturnValue(of({ ...view, gameData: afrikanTahti })))
        const text = element.textContent?.replace(/\s+/g, ' ') ?? ''

        expect(text).toContain('Title in Finnish')
        // Its other title is a chip with the language's code, named in full for screen readers and on hover (#412).
        const chips = [...element.querySelectorAll('[data-testid="also-known-as"] li')]
        expect(text).toContain('Also known as')
        // What a screen reader hears: the title, then the language's name.
        const heard = (chip: Element) =>
            [...chip.querySelectorAll(':scope > span:not([aria-hidden])')].map((part) => part.textContent).join('')
        expect(chips.map(heard)).toEqual(['Der Stern von Afrika (German)'])
        expect(chips[0]?.getAttribute('title')).toBe('German')
        expect(chips[0]?.querySelector('[lang="de"]')?.textContent).toBe('Der Stern von Afrika')
        expect(chips[0]?.querySelector('[aria-hidden="true"]')?.textContent?.trim()).toBe('· DE')
        expect(element.querySelector('[data-testid="also-known-as"] ul')?.getAttribute('aria-labelledby')).toBe('also-known-as')
    })

    it('shows no "also known as" row for a game known by one title', async () => {
        const { element } = await setup()

        expect(element.querySelector('[data-testid="also-known-as"]')).toBeNull()
        expect(element.textContent).not.toContain('Also known as')
    })

    it('does not label an English title for an English reader', async () => {
        const { element } = await setup()

        expect(element.textContent).not.toContain('Title in')
    })

    it('says nobody in your groups owns it only once your groups have loaded', async () => {
        const { element } = await setup()

        expect(element.querySelector('[aria-labelledby="owners-heading"]')?.textContent).toContain('Nobody in your groups owns it yet.')
    })

    it('does not say nobody owns it while your groups load', async () => {
        const { element } = await setup(undefined, undefined, { groupsStatus: 'loading' })
        const owners = element.querySelector('[aria-labelledby="owners-heading"]')

        expect(owners?.textContent).not.toContain('Nobody in your groups owns it yet.')
        expect(owners?.querySelector('app-async')?.getAttribute('aria-busy')).toBe('true')
    })

    it('says who owns it is unknown when your groups failed, with Retry', async () => {
        const { element, refreshUserGroups } = await setup(undefined, undefined, { groupsStatus: 'error' })
        const owners = element.querySelector('[aria-labelledby="owners-heading"]')

        expect(owners?.textContent).not.toContain('Nobody in your groups owns it yet.')
        expect(owners?.querySelector('[data-async="error"]')?.textContent).toContain(
            'Your groups could not be loaded, so who owns it is unknown.',
        )
        owners?.querySelector<HTMLButtonElement>('[data-async="error"] button')?.click()
        expect(refreshUserGroups).toHaveBeenCalledTimes(1)
    })

    it('asks the server for the latest nights with the game and how many there are in all (#252)', async () => {
        const { element, getUserGamesHistory, getUserHistorySummary } = await setup()

        expect(getUserGamesHistory).toHaveBeenCalledWith(1, { gameId: 18, before: undefined, limit: 6 })
        expect(getUserHistorySummary).toHaveBeenCalledWith(1, { gameId: 18 })
        expect(element.querySelector('#played-heading')?.textContent?.trim()).toBe('Played 7 times')
        expect(listedNights(element)).toEqual([40, 8, 2, 31, 22, 12])
    })

    it('reads older nights on request, after the last one shown', async () => {
        const { fixture, element, getUserGamesHistory } = await setup()
        const more = () => [...element.querySelectorAll('button')].find((button) => button.getAttribute('aria-controls') === 'game-plays')

        expect(more()?.textContent?.trim()).toBe('Show more plays')

        more()?.click()
        fixture.detectChanges()

        expect(getUserGamesHistory).toHaveBeenLastCalledWith(1, { gameId: 18, before: 12, limit: 20 })
        expect(listedNights(element)).toEqual([40, 8, 2, 31, 22, 12, 10])
        expect(more()).toBeUndefined()
    })

    it('counts the nights shown when the total does not load', async () => {
        const { element } = await setup(undefined, undefined, {
            getUserHistorySummary: vi.fn(() => throwError(() => new Error('offline'))),
        })

        expect(element.querySelector('#played-heading')?.textContent?.trim()).toBe('Played 6 times')
    })

    it('says when your plays could not load, and loads them on Try again', async () => {
        let fail = true
        const { fixture, element } = await setup(undefined, undefined, {
            getUserGamesHistory: vi.fn((userId: number, options: HistoryPageOptions) =>
                fail ? throwError(() => new Error('offline')) : serverHistory(userId, options),
            ),
        })
        const section = () => element.querySelector('section[aria-labelledby="played-heading"]') as HTMLElement

        expect(section().querySelector('[role="alert"]')?.textContent).toContain('Your plays could not be loaded.')

        fail = false
        section().querySelector('[role="alert"] button')?.dispatchEvent(new Event('click'))
        fixture.detectChanges()

        expect(listedNights(element)).toHaveLength(6)
    })

    it('keeps the plays on a heart, a rating or a profile edit, and reads them again when your history changes', async () => {
        const { fixture, component, getUserGamesHistory } = await setup()

        component.onWishlistChanged(true)
        fixture.detectChanges()
        expect(getUserGamesHistory).toHaveBeenCalledTimes(1)

        const edited = { id: 1, displayName: 'Ana B.' }
        TestBed.inject(DataService).currentUser.set(edited as never)
        fixture.detectChanges()
        expect(getUserGamesHistory).toHaveBeenCalledTimes(1)

        TestBed.inject(DataService).userHistoryRevision.set(1)
        fixture.detectChanges()
        expect(getUserGamesHistory).toHaveBeenCalledTimes(2)
    })

    it('shows the players of nights recorded with group people, each once', async () => {
        const { component, element } = await setup()
        const [wizardNight, , crowdedNight] = component.userHistoryFilteredComputed()

        expect(wizardNight?.players.map((player) => player.displayName)).toEqual(['bloddsword', 'Guest'])
        expect(crowdedNight?.players).toHaveLength(6)

        const rows = element.querySelectorAll('#game-plays li')
        expect(rows[0]?.querySelectorAll('app-image-profile')).toHaveLength(2)
        expect(rows[2]?.querySelectorAll('app-image-profile')).toHaveLength(5)
        expect(rows[2]?.textContent).toContain('+1')
    })

    describe('while Board Vault cannot be reached (#241)', () => {
        const unavailable = () => throwError(() => new HttpErrorResponse({ status: 503 }))

        it('says in place that the game could not load, with no toast, and loads it once Board Vault answers', async () => {
            const getGameView = vi.fn().mockReturnValueOnce(unavailable()).mockReturnValue(of(view))
            const { component, toast } = await setup(getGameView, () => TestBed.inject(ConnectivityService).reportUnreachable())

            expect(component.gameLoadError()).toBe(true)
            expect(toast.error).not.toHaveBeenCalled()

            TestBed.inject(ConnectivityService).reportAnswered()

            expect(component.gameLoadError()).toBe(false)
            expect(getGameView).toHaveBeenCalledTimes(2)
        })

        it('announces the failure as an alert with Retry (#248)', async () => {
            const { fixture } = await setup(vi.fn().mockReturnValue(unavailable()), () =>
                TestBed.inject(ConnectivityService).reportUnreachable(),
            )
            fixture.detectChanges()
            const alert = (fixture.nativeElement as HTMLElement).querySelector('[role="alert"]')

            expect(alert?.textContent).toContain('Game data could not be loaded.')
            expect(alert?.querySelector('button')?.textContent?.trim()).toBe('Retry')
        })

        it('still toasts when Board Vault is reachable', async () => {
            const { toast } = await setup(vi.fn().mockReturnValue(unavailable()))

            expect(toast.error).toHaveBeenCalledTimes(1)
        })

        it('does not load again a game that loaded', async () => {
            const getGameView = vi.fn().mockReturnValue(of(view))
            await setup(getGameView)

            TestBed.inject(ConnectivityService).retry()

            expect(getGameView).toHaveBeenCalledTimes(1)
        })
    })

    describe('a game Board Vault does not have', () => {
        const missing = () => throwError(() => new HttpErrorResponse({ status: 404, url: '/collection/users/1/games/999999' }))

        it('says so, with a way to Browse and no Retry, toast or connection advice', async () => {
            const { component, fixture, toast } = await setup(vi.fn().mockReturnValue(missing()))
            fixture.detectChanges()
            const alert = (fixture.nativeElement as HTMLElement).querySelector('[role="alert"]')

            expect(component.gameNotFound()).toBe(true)
            expect(component.gameLoadError()).toBe(false)
            expect(alert?.querySelector('h1')?.textContent?.trim()).toBe('This game is not in Board Vault.')
            expect(alert?.textContent).not.toContain('Check your connection')
            expect(alert?.querySelector('button')).toBeNull()
            expect(alert?.querySelector('a')?.getAttribute('href')).toBe('/collection/browse')
            expect(toast.error).not.toHaveBeenCalled()
        })

        it('is not asked for again when Board Vault answers again', async () => {
            const getGameView = vi.fn().mockReturnValue(missing())
            await setup(getGameView)

            TestBed.inject(ConnectivityService).retry()

            expect(getGameView).toHaveBeenCalledTimes(1)
        })
    })

    it('shows the page in its shape while the game loads, not a spinner (#261)', async () => {
        const { element } = await setup(vi.fn().mockReturnValue(NEVER))

        expect(element.querySelector('[data-testid="game-page-skeleton"]')).not.toBeNull()
        expect(element.querySelector('[role="status"]')?.textContent).toContain('Loading game data…')
        expect(element.querySelector('app-spinner')).toBeNull()
        expect(element.querySelector('#game-title')).toBeNull()
    })

    describe('your copy of the game', () => {
        const details = { purchaseDate: '2024-05-01', purchasePrice: 20, purchaseNotes: 'Second hand' }
        const none = { purchaseDate: null, purchasePrice: null, purchaseNotes: null }
        const mine: GameViewType = {
            ...view,
            ownedGameData: { ...details, editionId: null, title: 'Love Letter', titleLanguage: 'en' },
        }
        const failed = () => throwError(() => new HttpErrorResponse({ status: 409 }))
        const settle = () => new Promise((resolve) => setTimeout(resolve))

        it('forgets the purchase details with the copy, so the next one starts empty', async () => {
            const { component, patchGameOwnership } = await setup(vi.fn().mockReturnValue(of(mine)))
            expect(component.ownershipFormGroup.value).toEqual(details)

            component.removeFromCollection()
            component.addToCollection()
            await settle()

            expect(component.gameView$()?.ownedGameData).toMatchObject(none)
            expect(component.ownershipFormGroup.value).toEqual(none)
            component.saveOwnedGameDetails()
            expect(patchGameOwnership).toHaveBeenCalledWith(1, 18, none)
        })

        it('shows the copy added in another tab when adding it here fails', async () => {
            const getGameView = vi.fn().mockReturnValueOnce(of(view)).mockReturnValue(of(mine))
            const { component, toast, addGameToUserCollection, refreshUserGames } = await setup(getGameView)
            addGameToUserCollection.mockImplementation(failed)

            component.addToCollection()
            await settle()

            expect(toast.error).toHaveBeenCalledTimes(1)
            expect(component.gameView$()?.ownedGameData).toMatchObject(details)
            expect(component.ownershipFormGroup.value).toEqual(details)
            expect(component.isLoadingGameData()).toBe(false)
            expect(refreshUserGames).toHaveBeenCalled()
        })

        it('no longer shows a copy removed in another tab when removing it here fails', async () => {
            const getGameView = vi.fn().mockReturnValueOnce(of(mine)).mockReturnValue(of(view))
            const { component, removeGameFromUserCollection } = await setup(getGameView)
            removeGameFromUserCollection.mockImplementation(failed)

            component.removeFromCollection()

            expect(component.gameView$()?.ownedGameData).toBeNull()
            expect(component.ownershipFormGroup.value).toEqual(none)
        })

        it('keeps what you typed, and the page, when saving the details fails', async () => {
            const getGameView = vi.fn().mockReturnValue(of(mine))
            const { component, patchGameOwnership } = await setup(getGameView)
            patchGameOwnership.mockImplementation(failed)
            component.ownershipFormGroup.patchValue({ purchaseNotes: 'A gift' })

            component.saveOwnedGameDetails()
            expect(getGameView).toHaveBeenCalledTimes(2)
            expect(component.ownershipFormGroup.value.purchaseNotes).toBe('A gift')

            // Reading it again fails too: the page stays.
            getGameView.mockImplementation(failed)
            component.saveOwnedGameDetails()
            expect(component.gameLoadError()).toBe(false)
            expect(component.gameView$()?.ownedGameData).toMatchObject(details)
        })

        it('no longer shows a copy removed in another tab when saving its language fails', async () => {
            const editions: GameViewType['editions'] = [
                { id: 1, languageCode: 'en', title: 'Love Letter', isPrimary: true },
                { id: 2, languageCode: 'es', title: 'Love Letter', isPrimary: false },
            ]
            const getGameView = vi
                .fn()
                .mockReturnValueOnce(of({ ...mine, editions }))
                .mockReturnValue(of({ ...view, editions }))
            const { component } = await setup(getGameView, undefined, { setOwnedEdition: vi.fn(failed) })

            component.chooseCopyLanguage(2)

            expect(component.gameView$()?.ownedGameData).toBeNull()
            expect(component.copyLanguageFailed()).toBe(false)
        })

        it('shows the latest of two reads after two failures', async () => {
            const older = new Subject<GameViewType>()
            const newer = new Subject<GameViewType>()
            const getGameView = vi.fn().mockReturnValueOnce(of(mine)).mockReturnValueOnce(older).mockReturnValueOnce(newer)
            const { component, removeGameFromUserCollection } = await setup(getGameView)
            removeGameFromUserCollection.mockImplementation(failed)

            component.removeFromCollection()
            component.removeFromCollection()
            older.next({ ...mine })
            newer.next(view)

            expect(component.gameView$()?.ownedGameData).toBeNull()
        })

        it('drops the details of a copy replaced in another tab, keeping only what you typed', async () => {
            const replaced = { ...mine, ownedGameData: { ...mine.ownedGameData, ...none } } as GameViewType
            const getGameView = vi.fn().mockReturnValueOnce(of(mine)).mockReturnValue(of(replaced))
            const { component, patchGameOwnership } = await setup(getGameView)
            patchGameOwnership.mockImplementation(failed)
            component.ownershipFormGroup.patchValue({ purchasePrice: 35 })

            component.saveOwnedGameDetails()

            expect(component.ownershipFormGroup.value).toEqual({ ...none, purchasePrice: 35 })
        })

        it('takes details just saved for stored ones, not for typed ones', async () => {
            const replaced = { ...mine, ownedGameData: { ...mine.ownedGameData, ...none } } as GameViewType
            const getGameView = vi.fn().mockReturnValueOnce(of(mine)).mockReturnValue(of(replaced))
            const { component, patchGameOwnership, removeGameFromUserCollection } = await setup(getGameView)
            patchGameOwnership.mockReturnValue(of({ ...details, purchaseNotes: 'A gift' }))
            component.ownershipFormGroup.patchValue({ purchaseNotes: 'A gift' })
            component.saveOwnedGameDetails()

            removeGameFromUserCollection.mockImplementation(failed)
            component.removeFromCollection()

            expect(component.ownershipFormGroup.value).toEqual(none)
        })

        it('ignores what it read after a failure once something else changed here', async () => {
            const late = new Subject<GameViewType>()
            const getGameView = vi.fn().mockReturnValueOnce(of(mine)).mockReturnValue(late)
            const { component, removeGameFromUserCollection } = await setup(getGameView)
            removeGameFromUserCollection.mockImplementationOnce(failed)

            component.removeFromCollection()
            component.removeFromCollection()
            late.next(mine)

            expect(component.gameView$()?.ownedGameData).toBeNull()
        })
    })

    describe('your copy’s language (#412)', () => {
        const editions: GameViewType['editions'] = [
            { id: 1, languageCode: 'en', title: 'Love Letter', isPrimary: true },
            { id: 2, languageCode: 'es', title: 'Love Letter', isPrimary: false },
            { id: 3, languageCode: 'de', title: 'Love Letter', isPrimary: false },
        ]
        const owned = (editionId: number | null): GameViewType => ({
            ...view,
            editions,
            ownedGameData: {
                purchaseDate: null,
                purchasePrice: null,
                purchaseNotes: null,
                editionId,
                title: 'Love Letter',
                titleLanguage: editionId === 2 ? 'es' : editionId === 3 ? 'de' : 'en',
            },
        })
        const chips = (element: HTMLElement) => [...element.querySelectorAll<HTMLButtonElement>('[data-testid="copy-language"] button')]
        const pressed = (element: HTMLElement) =>
            chips(element)
                .filter((chip) => chip.getAttribute('aria-pressed') === 'true')
                .map((chip) => chip.textContent?.trim())

        it('offers each language as the box says it, with the one your copy is in chosen', async () => {
            const { element } = await setup(vi.fn().mockReturnValue(of(owned(2))))
            const fieldset = element.querySelector('[data-testid="copy-language"]')

            expect(fieldset?.querySelector('legend')?.textContent?.trim()).toBe('Your copy is in:')
            // The name carries its language; the tooltip, in the page's language, does not.
            expect(
                chips(element).map((chip) => [
                    chip.textContent?.trim(),
                    chip.querySelector('[lang]')?.getAttribute('lang'),
                    chip.lang,
                    chip.title,
                ]),
            ).toEqual([
                ['English', 'en', '', 'English'],
                ['Español', 'es', '', 'Spanish'],
                ['Deutsch', 'de', '', 'German'],
            ])
            expect(chips(element).every((chip) => chip.classList.contains('app-chip') && chip.type === 'button')).toBe(true)
            expect(pressed(element)).toEqual(['Español'])
            // No dialog to open and no word "edition" on the page any more.
            expect(element.textContent).not.toMatch(/edition/i)
        })

        it('chooses no chip while the language is not said', async () => {
            const { element } = await setup(vi.fn().mockReturnValue(of(owned(null))))

            expect(chips(element)).toHaveLength(3)
            expect(pressed(element)).toEqual([])
        })

        it.each([
            ['the language', 3, ['Deutsch']],
            ['no language after "Not sure"', null, []],
        ])('shows %s chosen while adding the game, without loading the page again', async (_name, editionId, chosen) => {
            const getGameView = vi.fn().mockReturnValue(of({ ...view, editions }))
            const { element, fixture, component, addGameToUserCollection } = await setup(getGameView)

            component.addToCollection()
            TestBed.inject(ShelfEditionService).question()?.answer({ editionId })
            await new Promise((resolve) => setTimeout(resolve))
            fixture.detectChanges()

            expect(addGameToUserCollection).toHaveBeenCalledWith(1, 18, editionId)
            expect(chips(element)).toHaveLength(3)
            expect(pressed(element)).toEqual(chosen)
            expect(getGameView).toHaveBeenCalledTimes(1)
        })

        it('saves a tapped language at once, and Undo puts the one before back', async () => {
            const { element, fixture, toast, setOwnedEdition, refreshUserGames } = await setup(vi.fn().mockReturnValue(of(owned(2))))

            chips(element)[2]?.click()
            fixture.detectChanges()

            expect(setOwnedEdition).toHaveBeenCalledWith(1, 18, 3)
            expect(pressed(element)).toEqual(['Deutsch'])
            expect(refreshUserGames).toHaveBeenCalled()
            expect(toast.success).toHaveBeenCalledWith('Your copy is in German.', expect.objectContaining({ label: 'Undo' }))

            toast.success.mock.calls[0]?.[1]?.run()
            fixture.detectChanges()

            expect(setOwnedEdition).toHaveBeenLastCalledWith(1, 18, 2)
            expect(pressed(element)).toEqual(['Español'])
        })

        it('clears the language when the chosen chip is tapped again, with Undo', async () => {
            const { element, fixture, toast, setOwnedEdition } = await setup(vi.fn().mockReturnValue(of(owned(2))))

            chips(element)[1]?.click()
            fixture.detectChanges()

            expect(setOwnedEdition).toHaveBeenCalledWith(1, 18, null)
            expect(pressed(element)).toEqual([])
            expect(toast.success).toHaveBeenCalledWith('Your copy’s language is no longer set.', expect.objectContaining({ label: 'Undo' }))

            toast.success.mock.calls[0]?.[1]?.run()
            fixture.detectChanges()

            expect(setOwnedEdition).toHaveBeenLastCalledWith(1, 18, 2)
            expect(pressed(element)).toEqual(['Español'])
        })

        it('keeps the stored language and locks the chips while it saves, keeping them focusable', async () => {
            const answer = new Subject<unknown>()
            const setOwnedEdition = vi.fn((): Observable<unknown> => answer)
            const { element, fixture } = await setup(vi.fn().mockReturnValue(of(owned(2))), undefined, { setOwnedEdition })

            chips(element)[0]?.click()
            fixture.detectChanges()

            expect(pressed(element)).toEqual(['Español'])
            expect(chips(element).every((chip) => chip.getAttribute('aria-disabled') === 'true' && !chip.disabled)).toBe(true)
            expect(chips(element)[0]?.getAttribute('aria-busy')).toBe('true')

            // A second tap while it saves is ignored.
            chips(element)[2]?.click()
            expect(setOwnedEdition).toHaveBeenCalledTimes(1)

            answer.next({ success: true })
            answer.complete()
            fixture.detectChanges()

            expect(pressed(element)).toEqual(['English'])
            expect(chips(element).some((chip) => chip.hasAttribute('aria-disabled') || chip.hasAttribute('aria-busy'))).toBe(false)
        })

        it('says next to the chips when saving fails, keeping the stored language so trying again is one tap', async () => {
            const setOwnedEdition = vi.fn((): Observable<unknown> => throwError(() => new HttpErrorResponse({ status: 500 })))
            const { element, fixture, toast } = await setup(vi.fn().mockReturnValue(of(owned(2))), undefined, { setOwnedEdition })

            chips(element)[0]?.click()
            fixture.detectChanges()

            expect(pressed(element)).toEqual(['Español'])
            expect(element.querySelector('[data-testid="copy-language"] [role="alert"]')?.textContent).toContain(
                'Your copy’s language could not be saved. Try again.',
            )
            expect(toast.success).not.toHaveBeenCalled()

            setOwnedEdition.mockReturnValue(of({ success: true }))
            chips(element)[0]?.click()
            fixture.detectChanges()

            expect(pressed(element)).toEqual(['English'])
            expect(element.querySelector('[data-testid="copy-language"] [role="alert"]')).toBeNull()
        })

        it('says so under the chips when Undo fails, keeping the language just saved', async () => {
            const setOwnedEdition = vi.fn((): Observable<unknown> => of({ success: true }))
            // The server has English once it is saved.
            const getGameView = vi
                .fn()
                .mockReturnValueOnce(of(owned(2)))
                .mockReturnValue(of(owned(1)))
            const { element, fixture, toast } = await setup(getGameView, undefined, { setOwnedEdition })

            chips(element)[0]?.click()
            fixture.detectChanges()
            setOwnedEdition.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 500 })))
            toast.success.mock.calls[0]?.[1]?.run()
            fixture.detectChanges()

            expect(setOwnedEdition).toHaveBeenLastCalledWith(1, 18, 2)
            expect(pressed(element)).toEqual(['English'])
            expect(element.querySelector('[data-testid="copy-language"] [role="alert"]')).not.toBeNull()
        })

        it('does nothing on Undo once the game is off My Games', async () => {
            const { element, fixture, toast, component, setOwnedEdition } = await setup(vi.fn().mockReturnValue(of(owned(2))))

            chips(element)[0]?.click()
            fixture.detectChanges()
            component.gameView$.update((game) => (game ? { ...game, ownedGameData: null } : game))
            toast.success.mock.calls[0]?.[1]?.run()

            expect(setOwnedEdition).toHaveBeenCalledTimes(1)
        })

        it('asks nothing for a game in one language, or one you do not own', async () => {
            const single = await setup(vi.fn().mockReturnValue(of({ ...owned(1), editions: editions.slice(0, 1) })))
            expect(single.element.querySelector('[data-testid="copy-language"]')).toBeNull()
            TestBed.resetTestingModule()

            const notOwned = await setup(vi.fn().mockReturnValue(of({ ...view, editions })))
            expect(notOwned.element.querySelector('[data-testid="copy-language"]')).toBeNull()
        })
    })
})
