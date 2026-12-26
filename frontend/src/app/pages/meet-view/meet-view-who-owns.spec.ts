import { signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router'
import { type Observable, of, throwError } from 'rxjs'
import { Api } from '../../api/api'
import type { MeetWithAttendeesAndGamesType, SessionNotOwnedGamesUpdatedType } from '../../api/api.types'
import { ToastService } from '../../components/toast/toast.service'
import { withStates } from '../../core/async/resource-state.testing'
import { DataService } from '../../core/services/data.service'
import { ShelfEditionService } from '../../core/services/shelf-edition.service'
import { MeetViewComponent } from './meet-view.component'

describe('MeetViewComponent asking who owns a played game nobody in the group has (#382)', () => {
    // Ana (1) and Bea (2) played Azul (5, nobody's), Brass (6, on Bea's shelf) and Catan (8, recorded for Leo, a group
    // person without an account) on night 70. Carla (3) was invited and could not make it.
    const game = (id: number, title: string) => ({
        id,
        title,
        titleTranslations: { en: title },
        imageUrl: '',
        gameAvgDuration: 45,
        minPlayers: 2,
        maxPlayers: 4,
    })
    const night = (change: Partial<MeetWithAttendeesAndGamesType> = {}): MeetWithAttendeesAndGamesType => ({
        id: 70,
        groupId: 7,
        createdBy: 1,
        meetDate: '2026-10-14T17:00:00.000Z',
        isConfirmed: true,
        status: 'completed',
        timezone: 'Europe/Madrid',
        notes: null,
        attendees: [1, 2, 3],
        attendeeStatuses: [
            { accountId: 1, rsvpStatus: 'accepted', attendanceStatus: 'attended' },
            { accountId: 2, rsvpStatus: 'accepted', attendanceStatus: 'attended' },
            { accountId: 3, rsvpStatus: 'declined', attendanceStatus: 'unknown' },
        ],
        playedGames: [5, 6, 8],
        plannedGames: [],
        skippedGames: [],
        playedGameParticipants: [5, 6, 8].map((gameId) => ({ gameId, participantIds: [1, 2] })),
        gameVotes: [],
        gameBringers: [],
        notOwnedGameIds: [],
        ...change,
    })
    const member = (id: number, displayName: string, games: Array<ReturnType<typeof game>> = []) => ({
        id,
        username: displayName.toLowerCase(),
        displayName,
        avatar: null,
        games,
        reviews: [],
    })

    /** Played games no member has, which the page reads one by one. */
    const nobodysTitles: Record<number, string> = { 5: 'Azul', 8: 'Catan', 9: 'Dixit' }
    const leo = {
        person: { id: 31, accountId: null, displayName: 'Leo', status: 'active' },
        ownership: [{ gameId: 8, status: 'asserted' }],
    }

    const setup = async ({
        viewer = 1,
        meet = night(),
        notOwnedAnswer = of({ sessionId: 70, notOwnedGameIds: [5] }) as Observable<SessionNotOwnedGamesUpdatedType>,
        people = [leo] as Array<{
            person: { id: number; accountId: number | null; displayName: string; status: string; standing?: string }
            ownership: Array<{ gameId: number; status: string }>
        }>,
    } = {}) => {
        const api = {
            savePlayResults: vi
                .fn()
                .mockReturnValue(of({ revision: 2, games: [{ gameId: 5, participantIds: [1, 2], outcome: 'team_win' }] })),
            getSessionDetailsById: vi.fn().mockReturnValue(of(meet)),
            getSessionRecording: vi
                .fn()
                .mockReturnValue(
                    of({ sessionId: 70, revision: 1, games: meet.playedGames.map((gameId) => ({ gameId, participantIds: [1, 2] })) }),
                ),
            // Played games no member has come with the plays, one by one.
            getGameView: vi.fn((_userId: number, gameId: number) => of({ gameData: game(gameId, nobodysTitles[gameId] ?? 'Unknown') })),
            getGroupPeople: vi.fn().mockReturnValue(of({ people: people.map((entry) => ({ ...entry, preferences: [] })) })),
            getGroupPersonCatalog: vi.fn().mockReturnValue(of([])),
            getRecommendations: vi.fn().mockReturnValue(of({ recommendations: [] })),
            setSessionGameNotOwned: vi.fn().mockReturnValue(notOwnedAnswer),
        }
        const group = {
            id: 7,
            name: 'Thursday group',
            createdBy: 1,
            members: [member(1, 'Ana'), member(2, 'Bea', [game(6, 'Brass')]), member(3, 'Carla')],
            placeholders: [],
        }
        const dataService = {
            currentUser: signal({ id: viewer, username: 'viewer', displayName: 'Viewer', avatar: null }),
            userGroups: signal([group]),
            groupWithShelf: vi.fn().mockResolvedValue(group),
            userReviews: signal([]),
            refreshUserMeets: vi.fn(),
            refreshUserHistory: vi.fn(),
            refreshUserGames: vi.fn(),
            refreshUserGroups: vi.fn(),
        }
        const toast = { success: vi.fn(), error: vi.fn() }
        const shelfEditions = { addToShelf: vi.fn().mockResolvedValue({ editionId: null }) }

        await TestBed.configureTestingModule({
            imports: [MeetViewComponent],
            providers: [
                provideRouter([]),
                { provide: Api, useValue: api },
                { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ sessionId: '70' }) } } },
                { provide: DataService, useValue: withStates(dataService) },
                { provide: ToastService, useValue: toast },
                { provide: ShelfEditionService, useValue: shelfEditions },
            ],
        }).compileComponents()

        const fixture = TestBed.createComponent(MeetViewComponent)
        fixture.autoDetectChanges()
        const settle = async () => {
            await new Promise((resolve) => setTimeout(resolve))
            await fixture.whenStable()
        }
        await settle()
        const element = fixture.nativeElement as HTMLElement
        /** The titles of the played games, and of those that ask who owns them. */
        const played = () => [...element.querySelectorAll('article h3[id^="played-game-"]')].map((heading) => heading.textContent?.trim())
        const asking = () =>
            [...element.querySelectorAll('[data-testid="who-owns"]')].map((question) =>
                question.closest('article')?.querySelector('h3')?.textContent?.trim(),
            )
        const answer = (title: string, name: string) =>
            [...element.querySelectorAll<HTMLButtonElement>(`[data-testid="who-owns"][aria-label="Who owns ${title}?"] button`)].find(
                (button) => button.textContent?.trim() === name,
            )
        return { element, api, dataService, toast, shelfEditions, settle, played, asking, answer }
    }

    it('saves a cooperative outcome instead of individual scores for a single play', async () => {
        const { element, api, settle } = await setup({ meet: night({ playedGames: [5] }) })
        const click = async (label: string) => {
            const button = [...element.querySelectorAll<HTMLButtonElement>('article button')].find(
                (item) => item.textContent?.trim() === label,
            )
            expect(button).toBeDefined()
            button?.click()
            await settle()
        }
        await click('Record results')
        await click('We won together')
        expect(element.querySelector('article input[type="number"]')).toBeNull()
        await click('Save results')
        expect(api.savePlayResults).toHaveBeenCalledWith(70, 0, { revision: 1, outcome: 'team_win', results: [] })
        expect(element.querySelector('article')?.textContent).toContain('We won together')
    })

    it('asks the people who were there about the played game nobody in the group has, and no other', async () => {
        const { element, played, asking, answer } = await setup()

        // Brass is on Bea's shelf, and Catan is recorded for Leo: both have an owner in the group.
        expect(played()).toEqual(['Azul', 'Brass', 'Catan'])
        expect(asking()).toEqual(['Azul'])
        expect(element.textContent).toContain('Nobody here has this. Is it yours?')
        expect(answer('Azul', 'It’s mine')).toBeDefined()
        expect(answer('Azul', 'Not ours')).toBeDefined()
    })

    it('does not ask someone who could not make it', async () => {
        const { played, asking } = await setup({ viewer: 3 })

        expect(played()).toEqual(['Azul', 'Brass', 'Catan'])
        expect(asking()).toEqual([])
    })

    it('does not ask before the night is finished', async () => {
        const { played, asking } = await setup({ meet: night({ status: 'active' }) })

        expect(played()).toEqual(['Azul', 'Brass', 'Catan'])
        expect(asking()).toEqual([])
    })

    it('does not ask once someone has said the game is nobody’s in the group', async () => {
        const { played, asking } = await setup({ meet: night({ notOwnedGameIds: [5] }) })

        expect(played()).toEqual(['Azul', 'Brass', 'Catan'])
        expect(asking()).toEqual([])
    })

    it('looks as before when every played game has an owner', async () => {
        const { played, asking } = await setup({ meet: night({ playedGames: [6, 8] }) })

        expect(played()).toEqual(['Brass', 'Catan'])
        expect(asking()).toEqual([])
    })

    it('still asks when the only owner recorded has left the group, or the ownership is not settled', async () => {
        const archived = await setup({ people: [{ ...leo, person: { ...leo.person, status: 'archived', standing: 'left' } }] })
        expect(archived.asking()).toEqual(['Azul', 'Catan'])
        TestBed.resetTestingModule()

        // Someone with an account who left: their person stays active (#461).
        const left = await setup({ people: [{ ...leo, person: { ...leo.person, accountId: 9, standing: 'left' } }] })
        expect(left.asking()).toEqual(['Azul', 'Catan'])
        TestBed.resetTestingModule()

        const disputed = await setup({ people: [{ ...leo, ownership: [{ gameId: 8, status: 'disputed' }] }] })
        expect(disputed.asking()).toEqual(['Azul', 'Catan'])
        TestBed.resetTestingModule()

        const rejected = await setup({ people: [{ ...leo, ownership: [{ gameId: 8, status: 'rejected' }] }] })
        expect(rejected.asking()).toEqual(['Azul', 'Catan'])
    })

    it('does not ask about a game recorded as yours through the person the group keeps for you', async () => {
        const { asking } = await setup({
            people: [
                leo,
                { person: { id: 32, accountId: 1, displayName: 'Ana', status: 'active' }, ownership: [{ gameId: 5, status: 'asserted' }] },
            ],
        })

        expect(asking()).toEqual([])
    })

    it('puts the game on your shelf with "It’s mine", and stops asking', async () => {
        const { element, settle, asking, answer, shelfEditions, dataService, toast } = await setup()

        answer('Azul', 'It’s mine')?.click()
        await settle()

        expect(shelfEditions.addToShelf).toHaveBeenCalledWith(1, { id: 5 }, 'Azul')
        expect(asking()).toEqual([])
        // My Games and the group's shelves are read again for the other pages.
        expect(dataService.refreshUserGames).toHaveBeenCalled()
        expect(dataService.refreshUserGroups).toHaveBeenCalled()
        expect(toast.success).toHaveBeenCalledWith('Azul is on your shelf now.')
        // Focus goes to the game the question was about, not back to the top of the page.
        expect(document.activeElement).toBe(element.querySelector('#played-game-link-5'))
    })

    it('keeps asking when you cancel the edition question, or adding fails', async () => {
        const { settle, asking, answer, shelfEditions, toast } = await setup()

        shelfEditions.addToShelf.mockResolvedValueOnce(null)
        answer('Azul', 'It’s mine')?.click()
        await settle()
        expect(asking()).toEqual(['Azul'])
        expect(toast.success).not.toHaveBeenCalled()

        shelfEditions.addToShelf.mockRejectedValueOnce(new Error('Board Vault could not be reached'))
        answer('Azul', 'It’s mine')?.click()
        await settle()
        expect(asking()).toEqual(['Azul'])
        expect(toast.error).toHaveBeenCalledWith('Could not add it to your shelf. Try again.')
        expect(answer('Azul', 'It’s mine')?.disabled).toBe(false)
    })

    it('says "Not ours" for everyone, with Undo, which asks again', async () => {
        const { settle, asking, answer, api, toast } = await setup()

        answer('Azul', 'Not ours')?.click()
        await settle()

        expect(api.setSessionGameNotOwned).toHaveBeenCalledWith(70, 5, true)
        expect(asking()).toEqual([])
        const [message, undo] = toast.success.mock.calls[0] as [string, { label: string; run: () => void }]
        expect(message).toBe('This game night won’t ask who owns Azul again.')
        expect(undo.label).toBe('Undo')

        api.setSessionGameNotOwned.mockReturnValue(of({ sessionId: 70, notOwnedGameIds: [] }))
        undo.run()
        await settle()
        expect(api.setSessionGameNotOwned).toHaveBeenLastCalledWith(70, 5, false)
        expect(asking()).toEqual(['Azul'])
    })

    it('takes "Not ours" back with Undo even while another answer is being saved', async () => {
        const { settle, asking, answer, api, toast, shelfEditions } = await setup({ meet: night({ playedGames: [5, 9] }) })

        answer('Azul', 'Not ours')?.click()
        await settle()
        const [, undo] = toast.success.mock.calls[0] as [string, { label: string; run: () => void }]

        // "It’s mine" on another game waits for the edition question while Undo comes in.
        let chooseEdition: (added: { editionId: number | null } | null) => void = () => {}
        shelfEditions.addToShelf.mockReturnValueOnce(
            new Promise<{ editionId: number | null } | null>((resolve) => (chooseEdition = resolve)),
        )
        answer('Dixit', 'It’s mine')?.click()
        await settle()
        api.setSessionGameNotOwned.mockReturnValue(of({ sessionId: 70, notOwnedGameIds: [] }))
        undo.run()
        await settle()

        expect(api.setSessionGameNotOwned).toHaveBeenLastCalledWith(70, 5, false)
        expect(asking()).toEqual(['Azul', 'Dixit'])
        // The pending answer still holds its buttons until it is done.
        expect(answer('Dixit', 'It’s mine')?.disabled).toBe(true)
        chooseEdition(null)
        await settle()
        expect(answer('Dixit', 'It’s mine')?.disabled).toBe(false)
    })

    it('keeps asking when "Not ours" could not be saved', async () => {
        const { settle, asking, answer, toast } = await setup({ notOwnedAnswer: throwError(() => new Error('down')) })

        answer('Azul', 'Not ours')?.click()
        await settle()

        expect(asking()).toEqual(['Azul'])
        expect(toast.error).toHaveBeenCalledWith('Could not save your answer. Try again.')
        expect(answer('Azul', 'Not ours')?.disabled).toBe(false)
    })
})
