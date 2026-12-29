import { HttpErrorResponse } from '@angular/common/http'
import { ChangeDetectorRef, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router'
import { firstValueFrom, type Observable, of, Subject, throwError } from 'rxjs'
import { Api } from '../../api/api'
import type { MeetWithAttendeesAndGamesType } from '../../api/api.types'
import { ToastService } from '../../components/toast/toast.service'
import { ResourceSignal, settledValue } from '../../core/async/resource-state'
import { withStates } from '../../core/async/resource-state.testing'
import { DataService } from '../../core/services/data.service'
import { ApiUnavailableError } from '../../core/utils/apiUnavailable'
import { MeetViewComponent } from './meet-view.component'

describe('MeetViewComponent participant safeguards', () => {
    const createMeet = (): MeetWithAttendeesAndGamesType => ({
        id: 99,
        groupId: 7,
        createdBy: 1,
        meetDate: '2026-09-04T19:00:00.000Z',
        isConfirmed: true,
        status: 'active',
        timezone: 'Europe/Madrid',
        notes: null,
        attendees: [1, 2],
        attendeeStatuses: [
            { accountId: 1, rsvpStatus: 'accepted', attendanceStatus: 'attended' },
            { accountId: 2, rsvpStatus: 'accepted', attendanceStatus: 'attended' },
        ],
        playedGames: [42],
        plannedGames: [42],
        skippedGames: [],
        playedGameParticipants: [{ gameId: 42, participantIds: [1, 2] }],
        gameResults: [],
        gameVotes: [],
        gameBringers: [],
    })

    const setup = async () => {
        const api = {
            changeSessionInvite: vi.fn().mockName('changeSessionInvite'),
            changeSessionAttendance: vi.fn().mockName('changeSessionAttendance'),
            changeSessionShortlist: vi.fn().mockName('changeSessionShortlist'),
            markPlayedGame: vi.fn().mockName('markPlayedGame'),
            unmarkPlayedGame: vi.fn().mockName('unmarkPlayedGame'),
            changeGamePlayer: vi.fn().mockName('changeGamePlayer'),
            getSessionDetailsById: vi.fn(() => throwError(() => new Error('not read'))).mockName('getSessionDetailsById'),
            updateSessionStatus: vi.fn().mockName('updateSessionStatus'),
            updateGameResults: vi.fn().mockName('updateGameResults'),
        }
        const dataService = {
            currentUser: signal(null),
            userGroups: signal([]),
            userReviews: signal([]),
            refreshGameReviews: vi.fn().mockName('refreshGameReviews'),
            refreshUserMeets: vi.fn().mockName('refreshUserMeets'),
            refreshUserHistory: vi.fn().mockName('refreshUserHistory'),
        }
        const toastService = {
            success: vi.fn().mockName('success'),
            error: vi.fn().mockName('error'),
        }

        await TestBed.configureTestingModule({
            imports: [MeetViewComponent],
            providers: [
                { provide: Api, useValue: api },
                { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ sessionId: '99' }) } } },
                {
                    provide: DataService,
                    useValue: withStates(dataService),
                },
                { provide: ToastService, useValue: toastService },
            ],
        }).compileComponents()

        const fixture = TestBed.createComponent(MeetViewComponent)
        const component = fixture.componentInstance
        component.userData = { id: 1 } as typeof component.userData
        component.groupData = {
            id: 7,
            name: 'Friday crew',
            members: [
                { id: 1, username: 'ana', displayName: 'Ana', avatar: null, games: [], reviews: [] },
                { id: 2, username: 'bo', displayName: '', avatar: null, games: [], reviews: [] },
            ],
        } as never
        component.meetData = createMeet()
        component.meetDataCopyOriginal = structuredClone(component.meetData)
        return { component, api, dataService, toastService }
    }

    it('keeps both identity sources and their scores in mixed legacy plays', async () => {
        const { component } = await setup()
        component.groupPeople = [
            {
                person: {
                    id: 11,
                    accountId: 1,
                    displayName: 'Ana',
                    status: 'active',
                    standing: 'member',
                    avatar: null,
                },
            },
        ] as never
        component.recording = {
            groupId: 7,
            sessionDate: '2026-09-04T19:00:00Z',
            timezone: 'Europe/Madrid',
            revision: 0,
            attendeeIds: [1],
            groupPersonIds: [11],
            games: [
                {
                    gameId: 42,
                    participantIds: [1],
                    participantPersonIds: [11],
                    results: [
                        { accountId: 1, isWinner: true, score: 7 },
                        { groupPersonId: 11, isWinner: false, score: 3 },
                    ],
                },
            ],
        }
        const players = component.roundPlayers(0)
        expect(players.map((person) => person.key)).toEqual(['p11', 'a1'])
        expect(players.map((person) => component.roundScore(0, person))).toEqual([3, 7])
        expect(players[1]?.displayName).toContain('separate account entry')
    })

    describe('roles (ADR-0019)', () => {
        it('lets an invitee who is coming run the night, but not shape or cancel it', async () => {
            const { component } = await setup()
            component.userData = { id: 2 } as typeof component.userData

            expect(component.isOrganizer).toBe(false)
            expect(component.canRunNight).toBe(true)
            expect(component.canShapeNight).toBe(false)
            expect(component.canRecordAttendance).toBe(true)
        })

        it('takes the night away from someone who declined', async () => {
            const { component } = await setup()
            component.userData = { id: 2 } as typeof component.userData
            component.meetData?.attendeeStatuses.splice(1, 1, { accountId: 2, rsvpStatus: 'declined', attendanceStatus: 'unknown' })

            expect(component.canRunNight).toBe(false)
            expect(component.canRecordAttendance).toBe(false)
        })

        it('makes the group owner an organizer of every night in the group', async () => {
            const { component } = await setup()
            component.userData = { id: 3 } as typeof component.userData
            component.groupData = { ...component.groupData, createdBy: 3 } as never

            expect(component.isOrganizer).toBe(true)
            expect(component.canShapeNight).toBe(true)
            expect(component.canRunNight).toBe(true)
        })

        it('counts whoever played a game as there', async () => {
            const { component } = await setup()
            const ana = component.invitedPeople.find((person) => person.accountId === 1)

            expect(ana && component.playedAnyGame(ana)).toBe(true)
        })
    })

    describe('deciding on the night', () => {
        const scheduled = async () => {
            const context = await setup()
            const meet = context.component.meetData
            if (meet) {
                meet.status = 'scheduled'
                meet.playedGames = []
                meet.playedGameParticipants = []
                meet.attendees = [1, 2]
                meet.attendeeStatuses = [
                    { accountId: 1, rsvpStatus: 'accepted', attendanceStatus: 'unknown' },
                    { accountId: 2, rsvpStatus: 'declined', attendanceStatus: 'unknown' },
                ]
            }
            context.component.groupData = {
                ...context.component.groupData,
                members: [
                    {
                        id: 1,
                        username: 'ana',
                        displayName: 'Ana',
                        avatar: null,
                        games: [{ id: 42, titleTranslations: { en: 'Azul' } }],
                        reviews: [],
                    },
                    {
                        id: 2,
                        username: 'bo',
                        displayName: 'Bo',
                        avatar: null,
                        games: [{ id: 43, titleTranslations: { en: 'Catan' } }],
                        reviews: [],
                    },
                ],
            } as never
            return context
        }

        it('only offers the games of the people coming', async () => {
            const { component } = await scheduled()

            expect(component.comingAccountIds).toEqual([1])
            expect(component.totalGames.map((game) => [game.id, game.active])).toEqual([
                [42, true],
                [43, false],
            ])
        })

        it('asks for suggestions for the people coming, and adds one to the shortlist with your vote', async () => {
            const { component, api } = await scheduled()
            const suggestion = { gameData: { id: 43 }, score: 80, explanation: { reasons: [], lastPlayedAt: null } }
            const getRecommendations = vi
                .fn()
                .mockReturnValue(of({ groupId: 7, attendeeIds: [1], recommendations: [suggestion], noResultReason: null }))
            const proposeSessionGame = vi
                .fn()
                .mockReturnValue(of({ sessionId: 99, plannedGameIds: [42, 43], gameVotes: [{ gameId: 43, accountIds: [1] }] }))
            Object.assign(api, { getRecommendations, proposeSessionGame })

            await component.loadSuggestions()
            expect(getRecommendations).toHaveBeenCalledWith({ groupId: 7, attendeeIds: [1] })
            expect(component.topSuggestions.map((entry) => entry.gameData.id)).toEqual([43])

            await component.addSuggestionToShortlist(43)
            expect(proposeSessionGame).toHaveBeenCalledWith(99, 43)
            expect(component.meetData?.plannedGames).toEqual([42, 43])
            expect(component.hasMyVote(43)).toBe(true)
        })

        it('orders the shortlist by votes and toggles your vote', async () => {
            const { component, api } = await scheduled()
            const meet = component.meetData
            if (!meet) return
            meet.plannedGames = [42, 43]
            meet.attendeeStatuses = [
                { accountId: 1, rsvpStatus: 'accepted', attendanceStatus: 'unknown' },
                { accountId: 2, rsvpStatus: 'accepted', attendanceStatus: 'unknown' },
            ]
            meet.gameVotes = [{ gameId: 43, accountIds: [2] }]

            expect(component.plannedGames.map((game) => game.id)).toEqual([43, 42])
            expect(component.voterNames(43)).toBe('Bo')

            const setSessionGameVote = vi.fn().mockReturnValue(
                of({
                    sessionId: 99,
                    gameVotes: [
                        { gameId: 43, accountIds: [2] },
                        { gameId: 42, accountIds: [1] },
                    ],
                }),
            )
            Object.assign(api, { setSessionGameVote })
            await component.toggleVote(42)

            expect(setSessionGameVote).toHaveBeenCalledWith(99, 42, true)
            expect(component.hasMyVote(42)).toBe(true)
            expect(component.voterNames(42)).toBe('you')
        })

        it('lets you bring a shortlisted game you own, and names who brings it', async () => {
            const { component, api } = await scheduled()
            const meet = component.meetData
            if (!meet) return
            meet.plannedGames = [42, 43]

            // Ana (you) owns Azul (42) and is coming; Bo owns Catan (43) but declined.
            expect(component.canBring(42)).toBe(true)
            expect(component.canBring(43)).toBe(false)
            expect(component.comingOwners(43)).toEqual([])

            const setSessionGameBringer = vi.fn().mockReturnValue(
                of({
                    sessionId: 99,
                    gameBringers: [{ gameId: 42, accountId: 1, groupPersonId: null, copyTitle: null, copyTitleLanguage: null }],
                }),
            )
            Object.assign(api, { setSessionGameBringer })
            await component.setBringer(42, {})

            expect(setSessionGameBringer).toHaveBeenCalledWith(99, 42, {})
            expect(component.bringerOf(42)).toEqual({ name: 'Ana', isMe: true, copy: null })
            expect(component.bringerOf(43)).toBeNull()

            // A bringer whose copy is another edition than the title shown names it (ADR-0025 rule 1).
            meet.gameBringers = [{ gameId: 42, accountId: 1, groupPersonId: null, copyTitle: 'Azul (Deutsch)', copyTitleLanguage: 'de' }]
            expect(component.bringerOf(42)?.copy).toEqual({ title: 'Azul (Deutsch)', language: 'de' })

            // Someone who left and stays on a night going on keeps their name (#461).
            meet.gameBringers = [{ gameId: 42, accountId: 9, groupPersonId: null, copyTitle: null, copyTitleLanguage: null }]
            meet.gameVotes = [{ gameId: 42, accountIds: [9] }]
            expect(component.bringerOf(42)?.name).toBe('Someone')
            component.groupPeople = [{ person: { id: 31, accountId: 9, displayName: 'Carla' }, ownership: [], preferences: [] }] as never
            expect(component.bringerOf(42)?.name).toBe('Carla')
            expect(component.voterNames(42)).toBe('Carla')
        })

        it('asks for nothing when everyone has declined', async () => {
            const { component, api } = await scheduled()
            component.meetData?.attendeeStatuses.splice(0, 1, { accountId: 1, rsvpStatus: 'declined', attendanceStatus: 'unknown' })
            const getRecommendations = vi.fn()
            Object.assign(api, { getRecommendations })

            await component.loadSuggestions()
            expect(getRecommendations).not.toHaveBeenCalled()
            expect(component.suggestionsError()).toBe(false)
        })

        it('does not suggest anything once the night has started', async () => {
            const { component } = await setup()

            await component.loadSuggestions()
            expect(component.suggestions()).toBeNull()
        })
    })

    it('does not allow a played game to lose its final participant', async () => {
        const { component, api, toastService } = await setup()
        const meetData = component.meetData
        expect(meetData).not.toBeNull()
        if (!meetData) return
        meetData.playedGameParticipants = [{ gameId: 42, participantIds: [1] }]

        await component.toggleGameParticipant(42, 1)

        expect(component.getGameParticipantIds(42)).toEqual([1])
        expect(api.changeGamePlayer).not.toHaveBeenCalled()
        expect(toastService.error).toHaveBeenCalledWith('Keep at least one participant for each played game.')
    })

    it('lists the played games in the order they were marked, a game marked again going last (#379)', async () => {
        const { component, api } = await setup()
        const meetData = component.meetData
        if (!meetData) throw new Error('no night')
        const game = (id: number, title: string) => ({ id, title, titleTranslations: {} }) as never
        const groupData = component.groupData
        if (!groupData) throw new Error('no group')
        groupData.members[0] = { ...groupData.members[0], games: [game(10, 'Azul'), game(20, 'Brass'), game(30, 'Cascadia')] } as never
        // As the server keeps them: Cascadia first, then Azul, whatever their catalogue order.
        meetData.playedGames = [30, 10]
        meetData.playedGameParticipants = [
            { gameId: 30, participantIds: [1, 2] },
            { gameId: 10, participantIds: [1, 2] },
        ]
        component.meetDataCopyOriginal = structuredClone(meetData)
        expect(component.playedGameDetails.map((played) => played.id)).toEqual([30, 10])

        // The server answers with the order it stored, which the page then shows.
        let stored = [30, 10]
        const answer = (playedGames: Array<number>) => {
            stored = playedGames
            return of({ ...createMeet(), playedGames, playedGameParticipants: [] })
        }
        api.markPlayedGame.mockImplementation((_id: number, gameId: number) => answer([...stored, gameId]))
        api.unmarkPlayedGame.mockImplementation((_id: number, gameId: number) => answer(stored.filter((id) => id !== gameId)))
        await component.onClickGame(20)
        // Only the game marked is sent (#459).
        expect(api.markPlayedGame).toHaveBeenLastCalledWith(99, 20, { participantIds: [1, 2] })
        expect(component.playedGameDetails.map((played) => played.id)).toEqual([30, 10, 20])

        await component.onClickGame(10)
        await component.onClickGame(10)
        expect(api.unmarkPlayedGame).toHaveBeenCalledExactlyOnceWith(99, 10)
        expect(api.markPlayedGame).toHaveBeenLastCalledWith(99, 10, { participantIds: [1, 2] })
        expect(component.playedGameDetails.map((played) => played.title)).toEqual(['Cascadia', 'Brass', 'Azul'])

        // Whatever the page sent, it shows the order the server answers with.
        api.markPlayedGame.mockReturnValueOnce(answer([20, 30, 10, 40]))
        await component.onClickGame(40)
        expect(component.meetData?.playedGames).toEqual([20, 30, 10, 40])
    })

    it('keeps skipped games distinct from the played count', async () => {
        const { component } = await setup()
        const meetData = component.meetData
        expect(meetData).not.toBeNull()
        if (!meetData) return
        meetData.skippedGames = [43, 44]

        expect(component.playedGamesCount).toBe(1)
        expect(component.skippedGamesCount).toBe(2)
    })

    it('reloads the cached history when a session is completed', async () => {
        const { component, api, dataService } = await setup()
        api.updateSessionStatus.mockReturnValue(of({ sessionId: 99, status: 'completed', sessionDate: '2026-08-16T19:30:00.000Z' }))

        await component.updateStatus('completed')

        expect(dataService.refreshUserMeets).toHaveBeenCalledOnce()
        expect(dataService.refreshUserHistory).toHaveBeenCalledOnce()
    })

    it('leaves the cached history alone when a session is cancelled', async () => {
        const { component, api, dataService } = await setup()
        api.updateSessionStatus.mockReturnValue(of({ sessionId: 99, status: 'cancelled', sessionDate: '2026-08-16T19:30:00.000Z' }))

        await component.updateStatus('cancelled')

        expect(dataService.refreshUserMeets).toHaveBeenCalledOnce()
        expect(dataService.refreshUserHistory).not.toHaveBeenCalled()
    })

    it('offers to cancel a night with nothing played, and confirms when finishing it anyway', async () => {
        const { component, api } = await setup()
        api.updateSessionStatus.mockReturnValue(of({ sessionId: 99, status: 'completed', sessionDate: '2026-08-16T19:30:00.000Z' }))
        const meetData = component.meetData
        if (!meetData) return
        meetData.status = 'active'
        meetData.playedGames = []

        component.requestStatusUpdate('completed')
        component.confirmStatusUpdate('cancelled')
        expect(api.updateSessionStatus).toHaveBeenLastCalledWith(99, { status: 'cancelled' })
        await vi.waitFor(() => expect(component.isUpdatingStatus).toBe(false))

        meetData.status = 'active'
        component.requestStatusUpdate('completed')
        component.confirmStatusUpdate()
        expect(api.updateSessionStatus).toHaveBeenLastCalledWith(99, { status: 'completed', noGamesPlayed: true })
    })

    it('requires an explicit review before completing or cancelling', async () => {
        const { component } = await setup()

        component.requestStatusUpdate('completed')
        expect(component.pendingStatus()).toBe('completed')
        component.cancelStatusUpdate()
        expect(component.pendingStatus()).toBeNull()
    })

    it('blocks removing the only attendee before sending an invalid request', async () => {
        const { component, api, toastService } = await setup()
        const meetData = component.meetData
        expect(meetData).not.toBeNull()
        if (!meetData) return
        meetData.attendees = [1]
        meetData.playedGameParticipants = []

        expect(await component.onClickMember(1)).toBe(false)

        expect(component.isAttendeeRemovalBlocked(1)).toBe(true)
        expect(component.hasPlayedGameAttendeeLock).toBe(false)
        expect(api.changeSessionInvite).not.toHaveBeenCalled()
        expect(toastService.error).toHaveBeenCalledWith('A session must retain at least one attendee.')
    })

    it('blocks removing an attendee recorded for a played game', async () => {
        const { component, api, toastService } = await setup()

        expect(await component.onClickMember(1)).toBe(false)

        expect(component.isAttendeeRemovalBlocked(1)).toBe(true)
        expect(component.hasPlayedGameAttendeeLock).toBe(true)
        expect(api.changeSessionInvite).not.toHaveBeenCalled()
        expect(toastService.error).toHaveBeenCalledWith('Remove this person from played games before removing them from the session.')
    })

    it('restores the participant selection when saving fails', async () => {
        const { component, api, toastService } = await setup()
        api.changeGamePlayer.mockReturnValue(throwError(() => new Error('temporary failure')))

        await component.toggleGameParticipant(42, 1)

        expect(component.getGameParticipantIds(42)).toEqual([1, 2])
        expect(component.isPersistingChanges).toBe(false)
        expect(toastService.error).toHaveBeenCalledWith('Could not save the played game changes.')
    })

    describe('when someone else recorded something meanwhile (#459)', () => {
        const theirs = [{ gameId: 30, results: [{ accountId: 2, groupPersonId: null, isWinner: true, score: 42 }] }]
        const timedOut = () => new ApiUnavailableError({ kind: 'timeout', outcomeUnknown: true, url: '/sessions/99/played-games' })
        // Bo marked Cascadia (30) and saved who won; this page still shows only 42.
        const stored = (): MeetWithAttendeesAndGamesType => ({
            ...createMeet(),
            playedGames: [42, 30, 50],
            plannedGames: [],
            playedGameParticipants: [42, 30, 50].map((gameId) => ({ gameId, participantIds: [1, 2] })),
            gameResults: theirs,
        })

        it('sends only the game marked, and shows their game with its results', async () => {
            const { component, api } = await setup()
            api.markPlayedGame.mockReturnValue(of(stored()))

            await component.onClickGame(50)

            expect(api.markPlayedGame).toHaveBeenCalledExactlyOnceWith(99, 50, { participantIds: [1, 2] })
            expect(component.meetData?.playedGames).toEqual([42, 30, 50])
            expect(component.resultsOf(30)).toEqual(theirs[0]?.results)
            expect(component.actionError()).toBeNull()
        })

        it('keeps results saved from this page while the answer was on its way', async () => {
            const { component, api } = await setup()
            const answer = new Subject<MeetWithAttendeesAndGamesType>()
            const mine = [{ accountId: 1, groupPersonId: null, isWinner: true, score: 7 }]
            api.markPlayedGame.mockReturnValue(answer)
            api.updateGameResults.mockReturnValue(of({ sessionId: 99, gameId: 42, results: mine }))

            const marking = component.onClickGame(50)
            component.startEditingResults(42)
            await component.saveResults()
            answer.next(stored())
            answer.complete()
            await marking

            expect(component.resultsOf(42)).toEqual(mine)
            expect(component.resultsOf(30)).toEqual(theirs[0]?.results)
        })

        it('shows what is saved, and says so, when the change is refused because of theirs', async () => {
            const { component, api } = await setup()
            // They unmarked the game whose player is being changed.
            const unmarked = { ...createMeet(), playedGames: [], plannedGames: [], skippedGames: [42], playedGameParticipants: [] }
            api.changeGamePlayer.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 409 })))
            api.getSessionDetailsById.mockReturnValue(of(unmarked) as never)

            await component.toggleGameParticipant(42, 1)

            expect(component.meetData?.playedGames).toEqual([])
            expect(component.meetData?.skippedGames).toEqual([42])
            expect(component.actionError()).toBe('The game night changed meanwhile. You now see what is saved.')
            expect(component.isPersistingChanges).toBe(false)
        })

        it('says nothing when the change was saved and only its answer was lost', async () => {
            const { component, api, toastService } = await setup()
            const saved = { ...createMeet(), playedGameParticipants: [{ gameId: 42, participantIds: [2] }] }
            api.changeGamePlayer.mockReturnValue(throwError(timedOut))
            api.getSessionDetailsById.mockReturnValue(of(saved) as never)

            await component.toggleGameParticipant(42, 1)

            expect(component.getGameParticipantIds(42)).toEqual([2])
            expect(component.actionError()).toBeNull()
            expect(toastService.error).not.toHaveBeenCalled()
        })

        it('does not claim to know when neither the change nor the night can be read', async () => {
            const { component, api } = await setup()
            api.markPlayedGame.mockReturnValue(throwError(timedOut))

            await component.onClickGame(50)

            expect(component.meetData?.playedGames).toEqual([42])
            expect(component.actionError()).toBe('We couldn’t confirm whether the change was saved. Reload the page to check.')
        })

        it('offers the editor of the plays when they are now kept one by one', async () => {
            const { component, api } = await setup()
            const plays = { sessionId: 99, revision: 3, games: [{ gameId: 42, participantIds: [1, 2], outcome: 'team_win' }] }
            api.changeGamePlayer.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 409 })))
            api.getSessionDetailsById.mockReturnValue(of(createMeet()) as never)
            Object.assign(api, { getSessionRecording: vi.fn(() => of(plays)) })

            await component.toggleGameParticipant(42, 1)

            expect(component.requiresRecordingEditor).toBe(true)
            expect(component.actionError()).toBe('The game night changed meanwhile. You now see what is saved.')
        })

        it('reads the whole night again when it was finished meanwhile', async () => {
            const { component, api } = await setup()
            api.markPlayedGame.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 400 })))
            api.getSessionDetailsById.mockReturnValue(of({ ...createMeet(), status: 'completed' }) as never)

            await component.onClickGame(50)

            expect(component.meetData?.status).toBe('completed')
            expect(component.actionError()).toBe('The game night changed meanwhile. You now see what is saved.')
        })

        it('goes back to how it was, and offers to try again, when nothing changed', async () => {
            const { component, api } = await setup()
            api.markPlayedGame.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 503 })))
            api.getSessionDetailsById.mockReturnValue(of(createMeet()) as never)

            await component.onClickGame(50)

            expect(component.meetData?.playedGames).toEqual([42])
            expect(component.getGameParticipantIds(42)).toEqual([1, 2])
            expect(component.actionError()).toContain('try again')
        })
    })

    it('saves group-person attendee changes through the participant contract', async () => {
        const { component, api } = await setup()
        const meetData = component.meetData
        expect(meetData).not.toBeNull()
        if (!meetData) return

        meetData.participants = [12, 13]
        meetData.participantStatuses = [
            { groupPersonId: 12, rsvpStatus: 'accepted', attendanceStatus: 'unknown' },
            { groupPersonId: 13, rsvpStatus: 'pending', attendanceStatus: 'unknown' },
        ]
        meetData.playedGamePersonParticipants = []
        component.groupPeople = [
            {
                person: { id: 12, accountId: null, displayName: 'Ana' } as never,
                ownership: [],
                preferences: [],
                claimable: false,
                suggested: false,
            },
            {
                person: { id: 13, accountId: 1, displayName: 'Carlos' } as never,
                ownership: [],
                preferences: [],
                claimable: false,
                suggested: false,
            },
        ]
        api.changeSessionInvite.mockReturnValue(of({ ...structuredClone(meetData), participants: [13] }))

        await component.onClickGroupPerson(12)

        expect(api.changeSessionInvite).toHaveBeenCalledWith(99, { groupPersonId: 12, invited: false })
        expect(component.meetData?.participants).toEqual([13])
    })

    it('keeps the group people invited as stored when a change is not saved, and says so', async () => {
        const { component, api, toastService } = await setup()
        const meetData = component.meetData
        if (!meetData) throw new Error('no night')
        meetData.participants = [12, 13]
        meetData.playedGamePersonParticipants = []
        component.groupPeople = [
            {
                person: { id: 12, accountId: null, displayName: 'Ana' } as never,
                ownership: [],
                preferences: [],
                claimable: false,
                suggested: false,
            },
            {
                person: { id: 13, accountId: 1, displayName: 'Carlos' } as never,
                ownership: [],
                preferences: [],
                claimable: false,
                suggested: false,
            },
        ]
        api.changeSessionInvite.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 503 })))

        await component.onClickGroupPerson(12)

        expect(api.changeSessionInvite).toHaveBeenCalledWith(99, { groupPersonId: 12, invited: false })
        expect(component.meetData?.participants).toEqual([12, 13])
        expect(component.inviteSaveError()).toEqual({ key: 'p12', name: 'Ana', adding: false, maybeSaved: false, checked: false })
        expect(component.inviteSaveErrorMessage).toBe('Couldn’t take Ana off the night. Try again.')
        expect(component.isPersistingChanges).toBe(false)
        expect(toastService.error).not.toHaveBeenCalled()
    })

    it('reads the group people invited again when it could not confirm the save', async () => {
        const { component, api } = await setup()
        const meetData = component.meetData
        if (!meetData) throw new Error('no night')
        meetData.participants = [12, 13]
        meetData.participantStatuses = [
            { groupPersonId: 12, rsvpStatus: 'accepted', attendanceStatus: 'unknown' },
            { groupPersonId: 13, rsvpStatus: 'pending', attendanceStatus: 'unknown' },
        ]
        meetData.playedGamePersonParticipants = []
        component.groupPeople = [
            {
                person: { id: 12, accountId: null, displayName: 'Ana' } as never,
                ownership: [],
                preferences: [],
                claimable: false,
                suggested: false,
            },
            {
                person: { id: 13, accountId: 1, displayName: 'Carlos' } as never,
                ownership: [],
                preferences: [],
                claimable: false,
                suggested: false,
            },
        ]
        // The removal was saved after all: the night as stored no longer has Ana.
        const stored = { ...structuredClone(meetData), participants: [13] }
        const getSessionDetailsById = vi.fn().mockReturnValue(of(stored))
        Object.assign(api, { getSessionDetailsById })
        api.changeSessionInvite.mockReturnValue(
            throwError(() => new ApiUnavailableError({ kind: 'timeout', outcomeUnknown: true, url: '/sessions/99/invites' })),
        )

        expect(await component.onClickGroupPerson(12)).toBe(true)

        expect(getSessionDetailsById).toHaveBeenCalledWith(99)
        expect(component.meetData?.participants).toEqual([13])
        expect(component.meetDataCopyOriginal?.participants).toEqual([13])
        expect(component.inviteSaveErrorMessage).toBe('We couldn’t confirm the change for Ana was saved. The list shows what is stored.')
    })

    it('no longer shows as there someone who declines, unless they played', async () => {
        const decline = async (players: Array<number>) => {
            const { component, api } = await setup()
            Object.assign(api, { updateSessionRsvp: vi.fn(() => of({ sessionId: 99, rsvpStatus: 'declined' })) })
            component.meetData = {
                ...createMeet(),
                meetDate: new Date().toISOString(),
                status: 'active',
                playedGames: [42],
                playedGameParticipants: [{ gameId: 42, participantIds: players }],
            }
            await component.updateRsvp('declined')
            TestBed.resetTestingModule()
            return component.meetData?.attendeeStatuses[0]
        }

        expect(await decline([2])).toEqual({ accountId: 1, rsvpStatus: 'declined', attendanceStatus: 'unknown' })
        expect(await decline([1, 2])).toEqual({ accountId: 1, rsvpStatus: 'declined', attendanceStatus: 'attended' })
    })

    describe('who is offered as playing before anyone is marked as there', () => {
        const status = (declined: boolean) => ({
            rsvpStatus: declined ? ('declined' as const) : ('accepted' as const),
            attendanceStatus: 'unknown' as const,
        })
        const open = async (declinedIds: Array<number>) => {
            const { component } = await setup()
            component.meetData = {
                ...createMeet(),
                playedGames: [],
                playedGameParticipants: [],
                attendeeStatuses: [1, 2].map((accountId) => ({ accountId, ...status(declinedIds.includes(accountId)) })),
                participants: [12, 13],
                participantStatuses: [12, 13].map((groupPersonId) => ({ groupPersonId, ...status(declinedIds.includes(groupPersonId)) })),
            }
            return component
        }

        it('leaves out whoever said they can’t make it', async () => {
            const component = await open([2, 13])
            expect(component.getGameParticipantIds(42)).toEqual([1])
            expect(component.getGameParticipantPersonIds(42)).toEqual([12])
        })

        it('includes someone who declined and was marked as there', async () => {
            const component = await open([2, 13])
            const [, bo] = component.meetData?.attendeeStatuses ?? []
            if (bo) bo.attendanceStatus = 'attended'
            expect(component.getGameParticipantIds(42)).toEqual([2])
        })

        it('offers everyone invited when they all declined, as a game needs a player', async () => {
            const component = await open([1, 2, 12, 13])
            expect(component.getGameParticipantIds(42)).toEqual([1, 2])
            expect(component.getGameParticipantPersonIds(42)).toEqual([12, 13])
        })
    })

    describe('who came, the shortlist and the results, changed by someone else meanwhile (#459)', () => {
        const refused = (status: number) => throwError(() => new HttpErrorResponse({ status }))
        const result = (accountId: number, isWinner: boolean, score: number | null) => ({ accountId, groupPersonId: null, isWinner, score })
        const attendance = (component: MeetViewComponent) => component.meetData?.attendeeStatuses.map((status) => status.attendanceStatus)

        it('sends one person, and shows whom others marked', async () => {
            const { component, api } = await setup()
            for (const status of component.meetData?.attendeeStatuses ?? []) status.attendanceStatus = 'unknown'
            api.changeSessionAttendance.mockReturnValue(of(createMeet()))
            await component.toggleAttendance(1)

            expect(api.changeSessionAttendance).toHaveBeenCalledWith(99, { accountId: 1, attended: true })
            expect(attendance(component)).toEqual(['attended', 'attended'])
        })

        it('puts back only the person whose attendance was not saved', async () => {
            const { component, api } = await setup()
            const answer = new Subject<MeetWithAttendeesAndGamesType>()
            api.changeSessionAttendance.mockReturnValue(answer)
            const saving = component.toggleAttendance(1)
            // Changed on screen by something else while the answer is on its way.
            const other = component.meetData?.attendeeStatuses[1]
            if (other) other.attendanceStatus = 'absent'
            answer.error(new HttpErrorResponse({ status: 503 }))
            await saving

            expect(attendance(component)).toEqual(['attended', 'absent'])
            expect(component.actionError()).toContain('Could not save attendance')
        })

        it('sends only what changed in the shortlist, and shows what others proposed', async () => {
            const { component, api } = await setup()
            if (component.meetData) Object.assign(component.meetData, { createdBy: 1, plannedGames: [50, 51] })
            component.userData = { id: 1 } as never
            component.plannedGameIdsDraft = [51, 52]
            api.changeSessionShortlist.mockReturnValue(
                of({ ...createMeet(), plannedGames: [51, 52, 53], gameVotes: [{ gameId: 53, accountIds: [2] }] }),
            )
            await component.savePlannedGames()

            expect(api.changeSessionShortlist).toHaveBeenCalledWith(99, { addGameIds: [52], removeGameIds: [50] })
            expect(component.meetData?.plannedGames).toEqual([51, 52, 53])
            expect(component.meetData?.gameVotes).toEqual([{ gameId: 53, accountIds: [2] }])
            expect(component.plannedGameIdsDraftChanged).toBe(false)
        })

        it('keeps what you changed in the results form, with what someone else saved, when they saved first', async () => {
            const { component, api, toastService } = await setup()
            component.startEditingResults(42)
            component.toggleDraftWinner('a2')
            component.setDraftScore('a2', '50')
            const theirs = [result(1, true, 42)]
            api.updateGameResults.mockReturnValue(refused(409))
            api.getSessionDetailsById.mockReturnValue(of({ ...createMeet(), gameResults: [{ gameId: 42, results: theirs }] }) as never)
            await component.saveResults()

            expect(component.editingResultsGameId).toBe(42)
            expect(component.resultsDraft).toEqual({ a1: { isWinner: true, score: 42 }, a2: { isWinner: true, score: 50 } })
            expect(component.actionError()).toContain('Someone else saved results for this game meanwhile')
            expect(toastService.success).not.toHaveBeenCalled()

            // Saved again, now from what is stored.
            api.updateGameResults.mockReturnValue(of({ sessionId: 99, gameId: 42, results: [...theirs, result(2, true, 50)] }))
            await component.saveResults()
            expect(api.updateGameResults).toHaveBeenLastCalledWith(99, 42, {
                results: [
                    { accountId: 1, isWinner: true, score: 42 },
                    { accountId: 2, isWinner: true, score: 50 },
                ],
                previousResults: [{ accountId: 1, isWinner: true, score: 42 }],
            })
            expect(component.editingResultsGameId).toBeNull()
        })

        it('takes the results as saved when they were, and only the answer was lost', async () => {
            const { component, api, toastService } = await setup()
            component.startEditingResults(42)
            component.toggleDraftWinner('a1')
            api.updateGameResults.mockReturnValue(refused(409))
            api.getSessionDetailsById.mockReturnValue(
                of({ ...createMeet(), gameResults: [{ gameId: 42, results: [result(1, true, null)] }] }) as never,
            )
            await component.saveResults()

            expect(component.editingResultsGameId).toBeNull()
            expect(component.actionError()).toBeNull()
            expect(toastService.success).toHaveBeenCalledWith('Results saved.')
        })

        it('does not say saved when the player you changed was taken out of the game', async () => {
            const { component, api, toastService } = await setup()
            if (component.meetData) component.meetData.gameResults = [{ gameId: 42, results: [result(2, true, 5)] }]
            component.startEditingResults(42)
            component.setDraftScore('a2', '6')
            api.updateGameResults.mockReturnValue(refused(400))
            api.getSessionDetailsById.mockReturnValue(
                of({ ...createMeet(), playedGameParticipants: [{ gameId: 42, participantIds: [1] }], gameResults: [] }) as never,
            )
            await component.saveResults()

            expect(toastService.success).not.toHaveBeenCalled()
            expect(component.actionError()).toBe('The game night changed meanwhile. You now see what is saved.')
            expect(component.resultsDraft).toEqual({ a1: { isWinner: false, score: null } })
        })

        it('does not open another results form while one is saving', async () => {
            const { component, api } = await setup()
            component.meetData?.playedGames.push(50)
            component.startEditingResults(42)
            component.toggleDraftWinner('a2')
            const answer = new Subject<never>()
            api.updateGameResults.mockReturnValue(answer)
            const saving = component.saveResults()
            component.startEditingResults(50)
            answer.error(new HttpErrorResponse({ status: 503 }))
            await saving

            expect(component.editingResultsGameId).toBe(42)
            expect(component.resultsDraft['a2']?.isWinner).toBe(true)
        })

        it('shows results and a shortlist saved while the night was read again', async () => {
            const { component, api } = await setup()
            const results = new Subject<unknown>()
            const shortlist = new Subject<MeetWithAttendeesAndGamesType>()
            const mine = [result(1, true, 7)]
            if (component.meetData) component.meetData.createdBy = 1
            component.userData = { id: 1 } as never
            component.startEditingResults(42)
            component.plannedGameIdsDraft = [51]
            api.updateGameResults.mockReturnValue(results)
            api.changeSessionShortlist.mockReturnValue(shortlist)
            const saving = [component.saveResults(), component.savePlannedGames()]
            component.meetData = { ...createMeet(), playedGames: [42, 50] }
            results.next({ sessionId: 99, gameId: 42, results: mine })
            results.complete()
            shortlist.next({ ...createMeet(), plannedGames: [51] })
            shortlist.complete()
            await Promise.all(saving)

            expect(component.resultsOf(42)).toEqual(mine)
            expect(component.meetData?.plannedGames).toEqual([51])
            // Read later than the shortlist's answer: its games stay.
            expect(component.meetData?.playedGames).toEqual([42, 50])
        })

        it('keeps a game marked while the shortlist was saving', async () => {
            const { component, api } = await setup()
            if (component.meetData) component.meetData.createdBy = 1
            component.userData = { id: 1 } as never
            component.plannedGameIdsDraft = [51]
            const shortlist = new Subject<MeetWithAttendeesAndGamesType>()
            api.changeSessionShortlist.mockReturnValue(shortlist)
            api.markPlayedGame.mockReturnValue(of({ ...createMeet(), playedGames: [42, 50] }))
            const saving = component.savePlannedGames()
            await component.onClickGame(50)
            shortlist.next({ ...createMeet(), plannedGames: [51] })
            shortlist.complete()
            await saving

            expect(component.meetData?.playedGames).toEqual([42, 50])
            expect(component.meetData?.plannedGames).toEqual([51])
        })

        it('keeps a skipped game put back on the shortlist while a played game was changing', async () => {
            const { component, api } = await setup()
            if (component.meetData) Object.assign(component.meetData, { createdBy: 1, skippedGames: [51] })
            component.userData = { id: 1 } as never
            component.plannedGameIdsDraft = [51]
            const shortlist = new Subject<MeetWithAttendeesAndGamesType>()
            api.changeSessionShortlist.mockReturnValue(shortlist)
            // Answered before the shortlist was saved, so it still lists the game as skipped.
            api.markPlayedGame.mockReturnValue(of({ ...createMeet(), playedGames: [42, 50], skippedGames: [51] }))
            const saving = component.savePlannedGames()
            await component.onClickGame(50)
            shortlist.next({ ...createMeet(), plannedGames: [51], skippedGames: [] })
            shortlist.complete()
            await saving

            expect(component.meetData?.playedGames).toEqual([42, 50])
            expect(component.meetData?.skippedGames).toEqual([])
            expect(component.meetData?.plannedGames).toEqual([51])
            expect(component.plannedGameIdsDraft).toEqual([51])
        })

        it('closes the results form of a game someone unmarked', async () => {
            const { component, api } = await setup()
            component.startEditingResults(42)
            component.toggleDraftWinner('a1')
            api.updateGameResults.mockReturnValue(refused(400))
            api.getSessionDetailsById.mockReturnValue(of({ ...createMeet(), playedGames: [], playedGameParticipants: [] }) as never)
            await component.saveResults()

            expect(component.editingResultsGameId).toBeNull()
            expect(component.actionError()).toBe('The game night changed meanwhile. You now see what is saved.')
        })
    })

    describe('a night with accounts and group people (#460)', () => {
        const member = (id: number, displayName: string) => ({
            id,
            username: displayName,
            displayName,
            avatar: null,
            games: [],
            reviews: [],
        })
        const person = (id: number, accountId: number | null, displayName: string) => ({
            person: { id, accountId, displayName, status: 'active', standing: 'member', avatar: null } as never,
            ownership: [],
            preferences: [],
            claimable: false,
            suggested: false,
        })
        const open = async () => {
            const opened = await setup()
            const { component } = opened
            component.groupData = { id: 7, createdBy: 1, members: [member(1, 'Ana'), member(2, 'Bo')] } as never
            component.groupPeople = [person(11, 1, 'Ana'), person(12, 2, 'Bo'), person(13, null, 'Guille'), person(14, null, 'Rosa')]
            component.userData = member(1, 'Ana') as never
            component.meetData = {
                ...createMeet(),
                playedGames: [42],
                playedGameParticipants: [],
                playedGamePersonParticipants: [{ gameId: 42, participantIds: [13] }],
                participants: [13],
                participantStatuses: [{ groupPersonId: 13, rsvpStatus: 'accepted', attendanceStatus: 'attended' }],
            }
            return { ...opened, meet: component.meetData }
        }

        it('shows and counts everyone, each person once', async () => {
            const { component } = await open()

            expect(component.invitedPeople.map((entry) => entry.key)).toEqual(['p13', 'a1', 'a2'])
            expect([component.attendeeCount, component.goingCount, component.comingCount, component.attendedCount]).toEqual([3, 3, 3, 3])
            expect(component.invitablePeople.map((entry) => [entry.key, component.isInvited(entry)])).toEqual([
                ['a1', true],
                ['a2', true],
                ['p13', true],
                ['p14', false],
            ])
            expect(component.currentRsvpStatus).toBe('accepted')
        })

        it('changes one person and keeps the rest', async () => {
            const { component, api, meet } = await open()
            api.changeSessionInvite.mockReturnValue(
                of({
                    ...structuredClone(meet),
                    participants: [13, 14],
                    participantStatuses: [
                        ...(meet.participantStatuses ?? []),
                        { groupPersonId: 14, rsvpStatus: 'pending', attendanceStatus: 'unknown' },
                    ],
                }),
            )

            const rosa = component.invitablePeople.find((entry) => entry.key === 'p14')
            if (!rosa) throw new Error('Rosa is not offered')
            await component.toggleInvite(rosa)

            expect(api.changeSessionInvite).toHaveBeenCalledWith(99, { groupPersonId: 14, invited: true })
            expect(component.invitedPeople.map((entry) => entry.key)).toEqual(['p13', 'p14', 'a1', 'a2'])
        })

        it('shows as players only those recorded', async () => {
            const { component } = await open()

            expect(component.playersOf(42).map((entry) => entry.key)).toEqual(['p13'])
        })

        it('still offers the last group person after taking them off', async () => {
            const { component, api, meet } = await open()
            meet.playedGames = []
            meet.playedGamePersonParticipants = []
            api.changeSessionInvite.mockReturnValue(
                of({ ...structuredClone(meet), participants: undefined, participantStatuses: undefined }),
            )
            await component.onClickGroupPerson(13)

            expect(component.invitedPeople.map((entry) => entry.key)).toEqual(['a1', 'a2'])
            expect(component.invitablePeople.map((entry) => entry.slot ?? entry.key)).toEqual(['p11', 'p12', 'p13', 'p14'])
            api.changeSessionInvite.mockReturnValue(of(structuredClone({ ...meet, participants: [13] })))
            expect(await component.onClickGroupPerson(13)).toBe(true)
            expect(api.changeSessionInvite).toHaveBeenLastCalledWith(99, { groupPersonId: 13, invited: true })
        })
    })

    it('sends group-person participants for a played game and blocks the last one', async () => {
        const { component, api, toastService } = await setup()
        const meetData = component.meetData
        expect(meetData).not.toBeNull()
        if (!meetData) return

        meetData.participants = [12, 13]
        meetData.participantStatuses = [
            { groupPersonId: 12, rsvpStatus: 'accepted', attendanceStatus: 'attended' },
            { groupPersonId: 13, rsvpStatus: 'accepted', attendanceStatus: 'attended' },
        ]
        meetData.playedGamePersonParticipants = [{ gameId: 42, participantIds: [12, 13] }]
        api.changeGamePlayer.mockReturnValue(
            of({
                ...createMeet(),
                playedGameParticipants: [],
                playedGamePersonParticipants: [{ gameId: 42, participantIds: [12] }],
            }),
        )

        await component.toggleGroupPersonGameParticipant(42, 13)

        expect(api.changeGamePlayer).toHaveBeenCalledWith(99, 42, { groupPersonId: 13, played: false })
        expect(component.getGameParticipantPersonIds(42)).toEqual([12])

        await component.toggleGroupPersonGameParticipant(42, 12)
        expect(api.changeGamePlayer).toHaveBeenCalledTimes(1)
        expect(toastService.error).toHaveBeenCalledWith('Keep at least one participant for each played game.')
    })

    describe('game results', () => {
        it('lists the players of a game and who won', async () => {
            const { component } = await setup()
            const meetData = component.meetData
            if (!meetData) throw new Error('missing meet')
            meetData.gameResults = [
                {
                    gameId: 42,
                    results: [
                        { accountId: 2, groupPersonId: null, isWinner: true, score: 31 },
                        { accountId: 1, groupPersonId: null, isWinner: false, score: 40 },
                    ],
                },
            ]

            expect(component.playersOf(42).map((person) => person.displayName)).toEqual(['Ana', 'bo'])
            expect(component.winnersSummary(42)).toBe('bo won')
            expect(component.scoresOf(42).map((entry) => [entry.person.key, entry.score])).toEqual([
                ['a1', 40],
                ['a2', 31],
            ])
        })

        it('names every winner of a shared win', async () => {
            const { component } = await setup()
            const meetData = component.meetData
            if (!meetData) throw new Error('missing meet')
            meetData.gameResults = [
                {
                    gameId: 42,
                    results: [
                        { accountId: 1, groupPersonId: null, isWinner: true, score: null },
                        { accountId: 2, groupPersonId: null, isWinner: true, score: null },
                    ],
                },
            ]

            expect(component.winnersSummary(42)).toBe('Ana and bo won')
        })

        it('saves winners and scores, leaving out players with neither', async () => {
            const { component, api, dataService, toastService } = await setup()
            api.updateGameResults.mockReturnValue(
                of({ sessionId: 99, gameId: 42, results: [{ accountId: 1, groupPersonId: null, isWinner: true, score: 12 }] }),
            )

            component.startEditingResults(42)
            component.toggleDraftWinner('a1')
            component.setDraftScore('a1', '12')
            component.setDraftScore('a2', '')
            await component.saveResults()

            expect(api.updateGameResults).toHaveBeenCalledWith(99, 42, {
                results: [{ accountId: 1, isWinner: true, score: 12 }],
                previousResults: [],
            })
            expect(component.meetData?.gameResults).toEqual([
                { gameId: 42, results: [{ accountId: 1, groupPersonId: null, isWinner: true, score: 12 }] },
            ])
            expect(component.editingResultsGameId).toBeNull()
            expect(dataService.refreshUserHistory).toHaveBeenCalledOnce()
            expect(toastService.success).toHaveBeenCalledWith('Results saved.')
        })

        it('keeps the form open when saving fails', async () => {
            const { component, api, toastService } = await setup()
            api.updateGameResults.mockReturnValue(throwError(() => new Error('temporary failure')))

            component.startEditingResults(42)
            component.toggleDraftWinner('a2')
            await component.saveResults()

            expect(component.editingResultsGameId).toBe(42)
            expect(component.resultsDraft['a2']).toEqual({ isWinner: true, score: null })
            expect(toastService.error).toHaveBeenCalledWith('Could not save the results.')
        })

        it('drops the result of a player taken out of the game', async () => {
            const { component, api } = await setup()
            const meetData = component.meetData
            if (!meetData) throw new Error('missing meet')
            meetData.gameResults = [{ gameId: 42, results: [{ accountId: 2, groupPersonId: null, isWinner: true, score: null }] }]
            api.changeGamePlayer.mockReturnValue(
                of({ ...createMeet(), playedGameParticipants: [{ gameId: 42, participantIds: [1] }], gameResults: [] }),
            )

            await component.toggleGameParticipant(42, 2)

            expect(component.meetData?.gameResults).toEqual([])
        })

        it('only lets people record results once the night has started', async () => {
            const { component } = await setup()
            const meetData = component.meetData
            if (!meetData) throw new Error('missing meet')

            expect(component.canRecordResults).toBe(true)
            meetData.status = 'completed'
            expect(component.canRecordResults).toBe(true)
            meetData.status = 'cancelled'
            expect(component.canRecordResults).toBe(false)
        })
    })

    it('offers the calendar only before the night is over', async () => {
        const { component } = await setup()
        const meetData = component.meetData
        if (!meetData) throw new Error('missing meet')

        // Started an hour ago: still going on.
        meetData.meetDate = new Date(Date.now() - 60 * 60 * 1000).toISOString()
        expect(component.canAddToCalendar).toBe(true)
        expect(component.googleCalendarLink).toContain('Game+night')
        // Started months ago and never finished: over, waiting for results.
        meetData.meetDate = '2026-09-04T19:00:00.000Z'
        expect(component.isAwaitingResults).toBe(true)
        expect(component.canAddToCalendar).toBe(false)
        meetData.status = 'completed'
        expect(component.canAddToCalendar).toBe(false)
    })
})

// Contributed in #71: the page must re-render when a request answers after the click (OnPush).
describe('MeetViewComponent rendered lifecycle actions', () => {
    // Some tests fake the clock; give it back even when one fails, so the fake date never leaks into the next.
    afterEach(() => vi.useRealTimers())

    const scheduledMeet = (): MeetWithAttendeesAndGamesType => ({
        id: 59,
        groupId: 7,
        createdBy: 1,
        meetDate: '2026-10-14T17:00:00.000Z',
        isConfirmed: false,
        status: 'scheduled',
        timezone: 'Europe/Madrid',
        notes: null,
        attendees: [1],
        attendeeStatuses: [{ accountId: 1, rsvpStatus: 'pending', attendanceStatus: 'unknown' }],
        playedGames: [],
        plannedGames: [],
        skippedGames: [],
        playedGameParticipants: [],
        gameVotes: [],
        gameBringers: [],
    })

    const setup = async () => {
        const statusResponse = new Subject<{ sessionId: number; status: 'active'; sessionDate: string }>()
        const rsvpResponse = new Subject<{ sessionId: number; rsvpStatus: 'accepted' }>()
        const api = {
            getSessionDetailsById: vi.fn().mockReturnValue(of(scheduledMeet())),
            getGroupPeople: vi.fn().mockReturnValue(of({ people: [] })),
            getGroupPersonCatalog: vi.fn().mockReturnValue(of({ people: [] })),
            updateSessionStatus: vi.fn().mockReturnValue(statusResponse),
            updateSessionRsvp: vi.fn().mockReturnValue(rsvpResponse),
        }
        const dataService = {
            currentUser: signal({ id: 1, username: 'ana', displayName: 'Ana', avatar: null }),
            userGroups: signal([
                {
                    id: 7,
                    name: 'Thursday group',
                    createdBy: 1,
                    members: [{ id: 1, username: 'ana', displayName: 'Ana', avatar: null, games: [], reviews: [] }],
                    games: [],
                },
            ]),
            userReviews: signal([]),
            refreshUserMeets: vi.fn(),
            refreshUserHistory: vi.fn(),
        }

        await TestBed.configureTestingModule({
            imports: [MeetViewComponent],
            providers: [
                provideRouter([]),
                { provide: Api, useValue: api },
                { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ sessionId: '59' }) } } },
                { provide: DataService, useValue: withStates(dataService) },
                { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
            ],
        }).compileComponents()

        const fixture = TestBed.createComponent(MeetViewComponent)
        fixture.autoDetectChanges()
        await fixture.whenStable()
        const element = fixture.nativeElement as HTMLElement
        const button = (name: string) => [...element.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)
        return { fixture, button, statusResponse, rsvpResponse, dataService }
    }

    it('asks before starting a night ahead of its date, then shows it live and dated now', async () => {
        vi.useFakeTimers({ now: new Date('2026-10-10T18:00:00.000Z'), toFake: ['Date'] })
        const { fixture, button, statusResponse } = await setup()

        button('Start game night')?.click()
        await fixture.whenStable()
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('Start this game night now?')

        button('Start now')?.click()
        await fixture.whenStable()
        expect(button('Start game night')?.disabled).toBe(true)

        statusResponse.next({ sessionId: 59, status: 'active', sessionDate: '2026-10-10T18:00:00.000Z' })
        statusResponse.complete()
        await fixture.whenStable()

        expect(button('Start game night')).toBeUndefined()
        expect(button('Finish game night')?.disabled).toBe(false)
        expect(button('Cancel game night')?.disabled).toBe(false)
        vi.useRealTimers()
    })

    it('starts a night on or after its date without asking', async () => {
        vi.useFakeTimers({ now: new Date('2026-10-14T17:30:00.000Z'), toFake: ['Date'] })
        const { fixture, button } = await setup()

        button('Start game night')?.click()
        await fixture.whenStable()

        expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Start this game night now?')
        expect(button('Start game night')?.disabled).toBe(true)
        vi.useRealTimers()
    })

    it('asks for results instead of answers once a planned night is over, and starts it without asking', async () => {
        vi.useFakeTimers({ now: new Date('2026-10-24T10:00:00.000Z'), toFake: ['Date'] })
        const { fixture, button, statusResponse } = await setup()
        const element = fixture.nativeElement as HTMLElement

        expect(element.textContent).toContain('Waiting for results')
        expect(element.textContent).toContain('This night is over.')
        expect(element.textContent).not.toContain('Can you make it?')
        expect(element.textContent).not.toContain('Add to calendar')
        expect(button('Start game night')).toBeUndefined()

        button('Record results')?.click()
        await fixture.whenStable()
        expect(element.textContent).not.toContain('Start this game night now?')
        expect(button('Record results')?.disabled).toBe(true)

        // The night keeps its date: the API only moves a night that starts early.
        statusResponse.next({ sessionId: 59, status: 'active', sessionDate: '2026-10-14T17:00:00.000Z' })
        statusResponse.complete()
        await fixture.whenStable()
        expect(button('Finish game night')?.disabled).toBe(false)
        expect(button('Cancel game night')?.disabled).toBe(false)
        expect(button('Record results')).toBeUndefined()
        // Started on its old date, it is still over: never "Live now", and no answers or calendar.
        expect(element.textContent).toContain('Waiting for results')
        expect(element.textContent).not.toContain('Live now')
        expect(element.textContent).not.toContain('Can you make it?')
        expect(element.textContent).not.toContain('Add to calendar')
        vi.useRealTimers()
    })

    it('still treats a night as planned on its evening, until twelve hours after it starts', async () => {
        vi.useFakeTimers({ now: new Date('2026-10-15T04:00:00.000Z'), toFake: ['Date'] })
        const { fixture, button } = await setup()
        const element = fixture.nativeElement as HTMLElement

        expect(element.textContent).toContain('Can you make it?')
        expect(button('Start game night')).toBeDefined()
        expect(button('Record results')).toBeUndefined()
        vi.useRealTimers()
    })

    it('marks you as going and frees the RSVP buttons once the RSVP is saved', async () => {
        vi.useFakeTimers({ now: new Date('2026-10-10T18:00:00.000Z'), toFake: ['Date'] })
        const { fixture, button, rsvpResponse, dataService } = await setup()

        button('I’m going')?.click()
        await fixture.whenStable()
        expect(button('I’m going')?.disabled).toBe(true)

        rsvpResponse.next({ sessionId: 59, rsvpStatus: 'accepted' })
        rsvpResponse.complete()
        await fixture.whenStable()

        expect(button('I’m going')?.getAttribute('aria-pressed')).toBe('true')
        expect(button('I’m going')?.disabled).toBe(false)
        expect(button('Can’t make it')?.disabled).toBe(false)
        // Home and Upcoming list your answer too.
        expect(dataService.refreshUserMeets).toHaveBeenCalled()
        vi.useRealTimers()
    })
})

describe('MeetViewComponent invite changes that are not saved', () => {
    const night = (attendees: Array<number>): MeetWithAttendeesAndGamesType => ({
        id: 59,
        groupId: 7,
        createdBy: 1,
        meetDate: '2026-12-14T17:00:00.000Z',
        isConfirmed: false,
        status: 'scheduled',
        timezone: 'Europe/Madrid',
        notes: null,
        attendees,
        attendeeStatuses: attendees.map((accountId) => ({
            accountId,
            rsvpStatus: 'pending' as const,
            attendanceStatus: 'unknown' as const,
        })),
        playedGames: [],
        plannedGames: [],
        skippedGames: [],
        playedGameParticipants: [],
        gameVotes: [],
        gameBringers: [],
    })

    const setup = async (attendees: Array<number> = [1]) => {
        const saveResponse = new Subject<MeetWithAttendeesAndGamesType>()
        const api = {
            getSessionDetailsById: vi.fn().mockReturnValue(of(night(attendees))),
            getGroupPeople: vi.fn().mockReturnValue(of({ people: [] })),
            getGroupPersonCatalog: vi.fn().mockReturnValue(of({ people: [] })),
            changeSessionInvite: vi.fn().mockReturnValue(saveResponse),
        }
        const toastService = { success: vi.fn(), error: vi.fn() }
        await TestBed.configureTestingModule({
            imports: [MeetViewComponent],
            providers: [
                provideRouter([]),
                { provide: Api, useValue: api },
                { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ sessionId: '59' }) } } },
                {
                    provide: DataService,
                    useValue: withStates({
                        currentUser: signal({ id: 1, username: 'ana', displayName: 'Ana', avatar: null }),
                        userGroups: signal([
                            {
                                id: 7,
                                name: 'Thursday group',
                                createdBy: 1,
                                members: [
                                    { id: 1, username: 'ana', displayName: 'Ana', avatar: null, games: [], reviews: [] },
                                    { id: 2, username: 'bo', displayName: 'Bo', avatar: null, games: [], reviews: [] },
                                ],
                                games: [],
                            },
                        ]),
                        userReviews: signal([]),
                        refreshUserMeets: vi.fn(),
                        refreshUserHistory: vi.fn(),
                    }),
                },
                { provide: ToastService, useValue: toastService },
            ],
        }).compileComponents()

        const fixture = TestBed.createComponent(MeetViewComponent)
        fixture.autoDetectChanges()
        /** Lets the answers pushed by a test reach the page (they resolve in microtasks), then renders. */
        const settle = async () => {
            await new Promise((resolve) => setTimeout(resolve))
            await fixture.whenStable()
        }
        await settle()
        const element = fixture.nativeElement as HTMLElement
        const people = element.querySelector('[aria-labelledby="people-heading"]') as HTMLElement
        const editorToggle = people.querySelector('button[aria-expanded]') as HTMLButtonElement
        editorToggle.click()
        await settle()
        const chip = (name: string) =>
            [...people.querySelectorAll<HTMLButtonElement>('[role="group"] button')].find(
                (button) => button.textContent?.trim() === name,
            ) as HTMLButtonElement
        const message = () => people.querySelector('[data-testid="invite-save-error"]')
        /**
         * Presses a chip the way a person does: saving disables it, and the browser then moves focus to the page.
         * jsdom keeps focus on a disabled button and won't blur it, so focus goes to a passing button that leaves.
         */
        const press = async (name: string) => {
            chip(name).focus()
            chip(name).click()
            const elsewhere = document.body.appendChild(document.createElement('button'))
            elsewhere.focus()
            elsewhere.remove()
            expect(document.activeElement).toBe(document.body)
            await settle()
        }
        return { fixture, settle, people, editorToggle, chip, message, press, api, saveResponse, toastService }
    }

    it('keeps the chip as stored while it saves, then shows the saved invite and gives focus back', async () => {
        const { settle, chip, message, press, saveResponse } = await setup()

        await press('Bo')

        expect(chip('Bo').getAttribute('aria-pressed')).toBe('false')
        expect(chip('Bo').getAttribute('aria-busy')).toBe('true')
        expect(chip('Bo').disabled).toBe(true)
        expect(chip('Ana').getAttribute('aria-busy')).toBeNull()

        saveResponse.next(night([1, 2]))
        saveResponse.complete()
        await settle()

        expect(chip('Bo').getAttribute('aria-pressed')).toBe('true')
        expect(chip('Bo').getAttribute('aria-busy')).toBeNull()
        expect(chip('Bo').disabled).toBe(false)
        expect(message()).toBeNull()
        expect(document.activeElement).toBe(chip('Bo'))
    })

    it('says an invite that was not saved, keeps the chips as stored and gives focus back', async () => {
        const { settle, chip, message, press, api, saveResponse, toastService } = await setup()

        await press('Bo')
        saveResponse.error(new HttpErrorResponse({ status: 503, url: '/sessions/59/invites' }))
        await settle()

        expect(chip('Bo').getAttribute('aria-pressed')).toBe('false')
        expect(chip('Bo').disabled).toBe(false)
        expect(message()?.getAttribute('role')).toBe('alert')
        expect(message()?.textContent?.trim()).toBe('Couldn’t add Bo to the night. Try again.')
        expect(chip('Bo').getAttribute('aria-describedby')).toBe(message()?.id)
        expect(chip('Ana').getAttribute('aria-describedby')).toBeNull()
        expect(document.activeElement).toBe(chip('Bo'))
        // Not read again: the change was not saved, so the chips already show what is stored.
        expect(api.getSessionDetailsById).toHaveBeenCalledTimes(1)
        expect(toastService.error).not.toHaveBeenCalled()
    })

    it('says a removal that was not saved and keeps the person invited', async () => {
        const { settle, people, chip, message, press, saveResponse } = await setup([1, 2])

        await press('Bo')
        saveResponse.error(new HttpErrorResponse({ status: 500 }))
        await settle()

        expect(chip('Bo').getAttribute('aria-pressed')).toBe('true')
        expect(message()?.textContent?.trim()).toBe('Couldn’t take Bo off the night. Try again.')
        expect(people.querySelector('ul')?.textContent).toContain('Bo')
    })

    it('reads the night again when it could not confirm the save, and keeps the chips locked meanwhile', async () => {
        const { fixture, settle, chip, message, press, api, saveResponse } = await setup()
        const stored = new Subject<MeetWithAttendeesAndGamesType>()
        api.getSessionDetailsById.mockReturnValue(stored)

        await press('Bo')
        saveResponse.error(new ApiUnavailableError({ kind: 'timeout', outcomeUnknown: true, url: '/sessions/59/invites' }))
        await settle()

        expect(api.getSessionDetailsById).toHaveBeenCalledTimes(2)
        expect(api.getSessionDetailsById).toHaveBeenLastCalledWith(59)
        expect(chip('Bo').disabled).toBe(true)
        expect(message()).toBeNull()
        // No change goes out while the night is read again: it would be based on a list that may be out of date.
        await fixture.componentInstance.onClickMember(2)
        expect(api.changeSessionInvite).toHaveBeenCalledTimes(1)
        // An answer saved meanwhile (RSVP and attendance save on their own) is not undone by the re-read.
        const ana = fixture.componentInstance.meetData?.attendeeStatuses.find((status) => status.accountId === 1)
        if (ana) ana.rsvpStatus = 'accepted'

        stored.next(night([1, 2]))
        stored.complete()
        await settle()

        expect(fixture.componentInstance.meetData?.attendeeStatuses.find((status) => status.accountId === 1)?.rsvpStatus).toBe('accepted')

        expect(chip('Bo').getAttribute('aria-pressed')).toBe('true')
        expect(chip('Bo').disabled).toBe(false)
        expect(message()?.textContent?.trim()).toBe('We couldn’t confirm the change for Bo was saved. The list shows what is stored.')
        expect(document.activeElement).toBe(chip('Bo'))
    })

    it('sends only the person changed, and shows whom others invited or took off meanwhile (#459)', async () => {
        const { settle, people, chip, press, api, saveResponse } = await setup()

        await press('Bo')
        expect(api.changeSessionInvite).toHaveBeenCalledWith(59, { accountId: 2, invited: true })
        saveResponse.next(night([2]))
        await settle()

        expect(chip('Ana').getAttribute('aria-pressed')).toBe('false')
        expect(chip('Bo').getAttribute('aria-pressed')).toBe('true')
        expect(people.querySelector('ul')?.textContent).not.toContain('Ana')
    })

    it.each([400, 409])('shows the night as stored when a change is refused because it had changed (%i)', async (status) => {
        const { fixture, settle, people, message, press, api, saveResponse } = await setup([1, 2])
        api.getSessionDetailsById.mockReturnValue(of({ ...night([1, 2]), status: 'completed' as const }))

        await press('Bo')
        saveResponse.error(new HttpErrorResponse({ status }))
        await settle()

        expect(fixture.componentInstance.meetData?.status).toBe('completed')
        expect(people.querySelector('[role="group"]')).toBeNull()
        expect(message()?.textContent?.trim()).toBe('The game night changed meanwhile. You now see what is saved.')
    })

    it('reads the group again when someone it does not know was invited meanwhile', async () => {
        const { settle, press, api, saveResponse } = await setup()
        await press('Bo')
        saveResponse.next(night([1, 2, 3]))
        await settle()

        expect(api.getSessionDetailsById).toHaveBeenCalledTimes(2)
        expect(api.getGroupPeople).toHaveBeenCalledTimes(2)
    })

    it('reads the group again when an invitation is refused, as the person may have left it', async () => {
        const { settle, message, press, api, saveResponse } = await setup()
        await press('Bo')
        saveResponse.error(new HttpErrorResponse({ status: 400 }))
        await settle()

        expect(api.getGroupPeople).toHaveBeenCalledTimes(2)
        expect(message()?.textContent?.trim()).toBe('The game night changed meanwhile. You now see what is saved.')
    })

    it('drops the votes of someone taken off, also when the answer was lost', async () => {
        const { fixture, settle, press, api, saveResponse } = await setup([1, 2])
        const component = fixture.componentInstance
        if (component.meetData) component.meetData.gameVotes = [{ gameId: 5, accountIds: [2] }]
        api.getSessionDetailsById.mockReturnValue(of(night([1])))
        await press('Bo')
        saveResponse.error(new ApiUnavailableError({ kind: 'timeout', outcomeUnknown: true, url: '/sessions/59/invites' }))
        await settle()

        expect(component.meetData?.gameVotes).toEqual([])
    })

    it('says a refused change was not saved when the night is as shown', async () => {
        const { chip, settle, message, press, saveResponse } = await setup([1, 2])

        await press('Bo')
        saveResponse.error(new HttpErrorResponse({ status: 400 }))
        await settle()

        expect(message()?.textContent?.trim()).toBe('Couldn’t take Bo off the night. Try again.')
        expect(chip('Bo').disabled).toBe(false)
    })

    it('asks for a reload when the night cannot be read again either', async () => {
        const { settle, chip, message, press, api, saveResponse } = await setup()
        api.getSessionDetailsById.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 0 })))

        await press('Bo')
        saveResponse.error(new ApiUnavailableError({ kind: 'network', outcomeUnknown: true, url: '/sessions/59/invites' }))
        await settle()

        expect(chip('Bo').getAttribute('aria-pressed')).toBe('false')
        expect(message()?.textContent?.trim()).toBe(
            'We couldn’t confirm the change for Bo was saved. Reload the page to see what is stored.',
        )
    })

    it('puts the message away on the next change and when the editor closes', async () => {
        const { settle, editorToggle, chip, message, press, api, saveResponse } = await setup()
        await press('Bo')
        saveResponse.error(new HttpErrorResponse({ status: 503 }))
        await settle()
        expect(message()).not.toBeNull()

        const retry = new Subject<MeetWithAttendeesAndGamesType>()
        api.changeSessionInvite.mockReturnValue(retry)
        await press('Bo')
        expect(message()).toBeNull()
        retry.error(new HttpErrorResponse({ status: 503 }))
        await settle()
        expect(message()).not.toBeNull()

        editorToggle.click()
        await settle()
        editorToggle.click()
        await settle()
        expect(chip('Bo')).toBeDefined()
        expect(message()).toBeNull()
    })

    it('still says a change was not saved when the editor was closed while it saved', async () => {
        const { settle, people, editorToggle, message, press, saveResponse } = await setup()
        await press('Bo')
        editorToggle.click()
        await settle()
        expect(people.querySelector('[role="group"]')).toBeNull()

        saveResponse.error(new HttpErrorResponse({ status: 503 }))
        await settle()

        expect(message()?.textContent?.trim()).toBe('Couldn’t add Bo to the night. Try again.')
    })

    it('gives no focus back when no save ran', async () => {
        const { fixture, settle, api } = await setup()
        const component = fixture.componentInstance
        const ana = component.invitablePeople.find((person) => person.displayName === 'Ana')
        if (!ana) throw new Error('Ana is not in the invite editor')
        // Ana's own chip is disabled (she can't be taken off), and a disabled button takes no focus anyway: an enabled
        // stand-in shows whether focus would be given back.
        const standIn = document.body.appendChild(document.createElement('button'))

        // Ana is the only one invited, so she can't be taken off: nothing is sent.
        await component.toggleInvite(ana, standIn)
        const elsewhere = document.body.appendChild(document.createElement('button'))
        elsewhere.focus()
        elsewhere.remove()
        fixture.changeDetectorRef.markForCheck()
        await settle()

        expect(api.changeSessionInvite).not.toHaveBeenCalled()
        expect(document.activeElement).toBe(document.body)
        standIn.remove()
    })

    it('leaves focus where it was moved while it saved', async () => {
        const { settle, editorToggle, chip, press, saveResponse } = await setup()
        await press('Bo')
        editorToggle.focus()

        saveResponse.error(new HttpErrorResponse({ status: 503 }))
        await settle()

        expect(chip('Bo').disabled).toBe(false)
        expect(document.activeElement).toBe(editorToggle)
    })

    it('answers quietly when the page was left while it saved', async () => {
        const { fixture, chip, saveResponse } = await setup()
        const component = fixture.componentInstance
        const bo = component.invitablePeople.find((person) => person.displayName === 'Bo')
        if (!bo) throw new Error('Bo is not in the invite editor')
        const saved = component.toggleInvite(bo, chip('Bo'))

        fixture.destroy()
        saveResponse.error(new ApiUnavailableError({ kind: 'timeout', outcomeUnknown: true, url: '/sessions/59/invites' }))

        // No focus is scheduled on the page that was left (afterNextRender would throw NG0911 there).
        await expect(saved).resolves.toBeUndefined()
    })
})

describe('MeetViewComponent loading a night without waiting for your groups (#258)', () => {
    const night = (): MeetWithAttendeesAndGamesType => ({
        id: 59,
        groupId: 7,
        createdBy: 1,
        meetDate: '2026-12-14T17:00:00.000Z',
        isConfirmed: false,
        status: 'scheduled',
        timezone: 'Europe/Madrid',
        notes: null,
        attendees: [1],
        attendeeStatuses: [{ accountId: 1, rsvpStatus: 'pending', attendanceStatus: 'unknown' }],
        playedGames: [],
        plannedGames: [],
        skippedGames: [],
        playedGameParticipants: [],
        gameVotes: [],
        gameBringers: [],
    })
    const group = (id: number, name: string) => ({
        id,
        name,
        createdBy: 1,
        members: [{ id: 1, username: 'ana', displayName: 'Ana', avatar: null, games: [], reviews: [] }],
        placeholders: [],
    })
    type Group = ReturnType<typeof group>
    type Groups = { list: Array<Group>; error?: boolean; loading?: boolean }
    const down = () => throwError(() => new ApiUnavailableError({ kind: 'network', outcomeUnknown: false, url: '/sessions/59' }))

    /** Starts a groups load, as a refresh from elsewhere does; `groupsAnswer` ends it. */
    let startGroupsLoad: () => void = () => undefined

    const setup = async (
        { list, error = false, loading = false }: Groups,
        answers: {
            details?: Observable<MeetWithAttendeesAndGamesType>
            group?: Observable<Group>
            recording?: Observable<unknown>
            /** Games whose read on its own fails. */
            unreadableGames?: Array<number>
        } = {},
    ) => {
        const api = {
            getSessionDetailsById: vi.fn().mockReturnValue(answers.details ?? of(night())),
            getSessionRecording: vi.fn().mockReturnValue(answers.recording ?? of({ sessionId: 59, revision: 1, games: [] })),
            getGroupOverview: vi.fn().mockReturnValue(answers.group ?? of(group(7, 'Thursday group'))),
            getGroupPeople: vi.fn().mockReturnValue(of({ people: [] })),
            getGroupPersonCatalog: vi.fn().mockReturnValue(of([])),
            getRecommendations: vi.fn().mockReturnValue(of({ recommendations: [] })),
            // A game read on its own: one no one in the group has.
            getGameView: vi.fn(
                (_userId: number, gameId: number): Observable<unknown> =>
                    answers.unreadableGames?.includes(gameId)
                        ? down()
                        : of({
                              gameData: {
                                  id: gameId,
                                  title: 'Azul',
                                  titleTranslations: { en: 'Azul' },
                                  imageUrl: '',
                                  gameAvgDuration: 45,
                                  minPlayers: 2,
                                  maxPlayers: 4,
                              },
                          }),
            ),
        }
        // The groups as DataService holds them (#256): a refresh keeps what is listed, a failure keeps it too.
        const groups = new ResourceSignal<Array<Group>>([])
        let groupsLoad: Subject<Array<Group>> | undefined
        startGroupsLoad = () => {
            groupsLoad = new Subject<Array<Group>>()
            groups.load(groupsLoad)
        }
        if (list.length > 0) groups.load(of(list))
        if (error) groups.load(throwError(() => new Error('Board Vault could not be reached')))
        else if (loading) startGroupsLoad()
        else if (list.length === 0) groups.load(of(list))
        const refreshUserGroups = vi.fn(() => startGroupsLoad())
        await TestBed.configureTestingModule({
            imports: [MeetViewComponent],
            providers: [
                provideRouter([]),
                { provide: Api, useValue: api },
                { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ sessionId: '59' }) } } },
                {
                    provide: DataService,
                    useValue: withStates({
                        currentUser: signal({ id: 1, username: 'ana', displayName: 'Ana', avatar: null }),
                        userGroups: groups.value,
                        userGroupsState: groups.state,
                        refreshUserGroups,
                        // As DataService reads one group with its games (#262): the listed one, unless asked afresh.
                        groupWithShelf: (groupId: number, fresh: boolean) => {
                            const listed = fresh ? undefined : settledValue(groups.state())?.find((candidate) => candidate.id === groupId)
                            return listed ? Promise.resolve(listed) : firstValueFrom(api.getGroupOverview(1, groupId))
                        },
                        userReviews: signal([]),
                        refreshUserMeets: vi.fn(),
                        refreshUserHistory: vi.fn(),
                    }),
                },
                { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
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
        const text = () => element.textContent ?? ''
        const retry = () => [...element.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Retry')
        const header = () => element.querySelector('app-session-summary')
        /** The groups answer, as DataService records it. */
        const groupsAnswer = async (answer: Groups) => {
            if (!groupsLoad) startGroupsLoad()
            const load = groupsLoad as Subject<Array<Group>>
            groupsLoad = undefined
            if (answer.error) load.error(new Error('Board Vault could not be reached'))
            else {
                load.next(answer.list)
                load.complete()
            }
            await settle()
        }
        return { fixture, component: fixture.componentInstance, api, text, retry, header, settle, groupsAnswer, refreshUserGroups }
    }

    it('asks for the night and its plays at once, while your groups are still loading', async () => {
        const details = new Subject<MeetWithAttendeesAndGamesType>()
        const { api, text } = await setup({ list: [], loading: true }, { details })

        expect(api.getSessionDetailsById).toHaveBeenCalledWith(59)
        expect(api.getSessionRecording).toHaveBeenCalledWith(59)
        // The group, its people and its catalogue need the night's group: asked for once it is known.
        expect(api.getGroupOverview).not.toHaveBeenCalled()
        expect(api.getGroupPeople).not.toHaveBeenCalled()
        expect(text()).toContain('Loading session…')
    })

    describe('a shortlisted game no one in the group has any more', () => {
        // Azul (42) is on the shortlist with a vote, but its owner took it off their shelf: no one in the group has it.
        const shortlisted = () => of({ ...night(), plannedGames: [42], gameVotes: [{ gameId: 42, accountIds: [1] }] })

        it('stays on the shortlist and in its count, as a game nobody coming owns', async () => {
            const { component, api, text } = await setup({ list: [group(7, 'Thursday group')] }, { details: shortlisted() })

            expect(api.getGameView).toHaveBeenCalledTimes(1)
            expect(api.getGameView).toHaveBeenCalledWith(1, 42)
            expect(component.plannedGames.map((game) => game.id)).toEqual([42])
            expect(component.sessionStats.find((stat) => stat.label === 'Shortlisted')?.value).toBe(1)
            expect(text()).toContain('Azul')
            expect(text()).toContain('Nobody coming owns it')
            expect(text()).not.toContain('No games shortlisted yet.')
        })

        it('can be taken off in the shortlist editor, and stays there to be put back until it is saved', async () => {
            const { fixture, component, api } = await setup({ list: [group(7, 'Thursday group')] }, { details: shortlisted() })
            const chip = () =>
                [...(fixture.nativeElement as HTMLElement).querySelectorAll('fieldset button.app-chip')].find((button) =>
                    button.textContent?.includes('Azul'),
                ) as HTMLButtonElement | undefined
            const changeSessionShortlist = vi.fn().mockReturnValue(of(night()))
            Object.assign(api, { changeSessionShortlist })
            component.isEditingShortlist = true
            fixture.componentRef.injector.get(ChangeDetectorRef).markForCheck()
            await fixture.whenStable()

            expect(chip()?.getAttribute('aria-pressed')).toBe('true')
            chip()?.click()
            await fixture.whenStable()
            expect(chip()?.getAttribute('aria-pressed')).toBe('false')

            await component.savePlannedGames()
            await fixture.whenStable()
            expect(changeSessionShortlist).toHaveBeenCalledWith(59, { addGameIds: [], removeGameIds: [42] })
            expect(chip()).toBeUndefined()
        })

        it.each([
            ['shortlisted', { plannedGames: [42] }],
            ['unmarked before', { skippedGames: [42] }],
        ])('can be marked as played on the night when %s', async (_state, games) => {
            const details = of({ ...night(), status: 'active' as const, ...games })
            const { fixture, component } = await setup({ list: [group(7, 'Thursday group')] }, { details })
            const mark = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find(
                (button) => button.textContent?.includes('Azul') && button.textContent.includes('Nobody coming owns it'),
            )

            expect(component.hiddenPlayableGameCount).toBe(0)
            expect(mark?.disabled).toBe(false)
        })

        it('can be unmarked and marked again, and leaves the shortlist being edited', async () => {
            const details = of({ ...night(), status: 'active' as const, plannedGames: [42] })
            const { component, api } = await setup({ list: [group(7, 'Thursday group')] }, { details })
            const stored = (playedGames: Array<number>, skippedGames: Array<number>) =>
                of({ ...night(), status: 'active' as const, playedGames, skippedGames })
            Object.assign(api, {
                markPlayedGame: vi.fn(() => stored([42], [])),
                unmarkPlayedGame: vi.fn(() => stored([], [42])),
            })

            await component.onClickGame(42)
            expect(component.plannedGameIdsDraftChanged).toBe(false)
            await component.onClickGame(42)
            expect(component.meetData?.playedGames).toEqual([])
            expect(component.playedSectionGames.map((game) => game.id)).toEqual([42])
        })

        it.each([
            ['how many can play', { minPlayers: 2, maxPlayers: 4 }, 'Shortlisted · 2–4 players'],
            ['no loose separator when the game does not say it (#458)', { minPlayers: 0, maxPlayers: 0 }, 'Shortlisted'],
        ])('says under a shortlisted game to mark as played: %s', async (_case, players, line) => {
            const thursday = group(7, 'Thursday group')
            const game = { id: 42, title: 'Azul', titleTranslations: { en: 'Azul' }, gameAvgDuration: 45, ...players }
            const owned = { ...thursday, members: thursday.members.map((member) => ({ ...member, games: [game] as never })) }
            const details = of({ ...night(), status: 'active' as const, plannedGames: [42] })
            const { fixture } = await setup({ list: [owned] }, { details })
            const lines = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button span.text-xs')]

            expect(lines.map((element) => element.textContent?.trim())).toContain(line)
        })

        it('reads nothing more when the group still has every shortlisted game', async () => {
            const thursday = group(7, 'Thursday group')
            const owned = {
                ...thursday,
                members: thursday.members.map((member) => ({
                    ...member,
                    games: [{ id: 42, title: 'Azul', titleTranslations: { en: 'Azul' } }] as never,
                })),
            }
            const { component, api } = await setup({ list: [owned] }, { details: shortlisted() })

            expect(api.getGameView).not.toHaveBeenCalled()
            expect(component.plannedGames.map((game) => game.id)).toEqual([42])
        })

        it('still shows the night when that game cannot be read', async () => {
            const { component, api, text, header } = await setup(
                { list: [group(7, 'Thursday group')] },
                { details: shortlisted(), unreadableGames: [42] },
            )

            expect(api.getGameView).toHaveBeenCalledWith(1, 42)
            expect(header()).not.toBeNull()
            expect(component.detailsState().status).toBe('ready')
            expect(text()).toContain('Thursday group')
            expect(component.plannedGames).toEqual([])
        })

        it('keeps the games it could read when another cannot be read', async () => {
            const details = of({ ...night(), plannedGames: [42, 43] })
            const { component } = await setup({ list: [group(7, 'Thursday group')] }, { details, unreadableGames: [43] })

            expect(component.plannedGames.map((game) => game.id)).toEqual([42])
        })

        it('reads a game shortlisted and played once, and says when a played one cannot be read', async () => {
            const recording = of({
                sessionId: 59,
                revision: 1,
                groupId: 7,
                sessionDate: '2026-12-14T17:00:00.000Z',
                timezone: 'Europe/Madrid',
                games: [{ gameId: 42 }, { gameId: 44 }],
            })
            const { component, api } = await setup(
                { list: [group(7, 'Thursday group')] },
                { details: shortlisted(), recording, unreadableGames: [44] },
            )

            expect(api.getGameView.mock.calls.filter(([, gameId]) => gameId === 42)).toHaveLength(1)
            expect(component.plannedGames.map((game) => game.id)).toEqual([42])
            expect(component.recordingError).toBe(true)
        })
    })

    it('shows the header as soon as the night arrives, and the rest once its group, people and plays have', async () => {
        const answer = new Subject<Group>()
        const { component, api, text, header, settle } = await setup({ list: [], loading: true }, { group: answer })

        // One wave: the group alone, its people, and the suggestions, all asked for together.
        expect(api.getGroupOverview).toHaveBeenCalledWith(1, 7)
        expect(api.getGroupPeople).toHaveBeenCalledWith(7, true)
        expect(api.getRecommendations).toHaveBeenCalledTimes(1)
        expect(header()).not.toBeNull()
        expect(header()?.textContent).toContain('Dec')
        expect(header()?.textContent).not.toMatch(/^\s*·/m)
        // Nothing that depends on the group yet: each count a placeholder under its label (#260), no "not available".
        const placeholders = header()?.querySelectorAll('[data-testid="stat-placeholder"]') ?? []
        expect(placeholders.length).toBeGreaterThan(0)
        expect(header()?.querySelector('dl')?.getAttribute('aria-busy')).toBe('true')
        expect(component.detailsState().status).toBe('loading')
        expect(text()).not.toContain('This session could not be loaded.')
        expect(component.loaded).toBe(false)

        answer.next(group(7, 'Thursday group'))
        answer.complete()
        await settle()

        expect(component.loaded).toBe(true)
        expect(text()).not.toContain('Loading session…')
        expect(header()?.textContent).toContain('Thursday group')
        expect(header()?.textContent).toContain('Invited')
        expect(header()?.querySelector('[data-testid="stat-placeholder"]')).toBeNull()
        expect(text()).toContain('Thursday group')
    })

    it('shows the games played in the order kept, and says how to change it while the night goes on (#379)', async () => {
        const game = (id: number, title: string) => ({ id, title, titleTranslations: {}, image: null }) as never
        const shelf = { ...group(7, 'Thursday group') }
        shelf.members = [{ ...shelf.members[0], games: [game(10, 'Azul'), game(20, 'Brass'), game(30, 'Cascadia')] }] as never
        const live = (playedGames: Array<number>): MeetWithAttendeesAndGamesType => ({
            ...night(),
            status: 'active',
            attendeeStatuses: [{ accountId: 1, rsvpStatus: 'accepted', attendanceStatus: 'attended' }],
            playedGames,
            playedGameParticipants: playedGames.map((gameId) => ({ gameId, participantIds: [1] })),
        })
        const { fixture, settle } = await setup({ list: [shelf] }, { details: of(live([30, 10, 20])) })
        await settle()
        const element = fixture.nativeElement as HTMLElement
        const titles = () =>
            [...element.querySelectorAll('ol[data-testid="played-games"] > li')].map((row) =>
                ['Azul', 'Brass', 'Cascadia'].find((title) => row.textContent?.includes(title)),
            )

        expect(titles()).toEqual(['Cascadia', 'Azul', 'Brass'])
        expect(element.querySelector('[data-testid="played-order-hint"]')?.textContent).toContain('use Edit games and players')

        const component = fixture.componentInstance
        // The page draws on its own changes only (OnPush): ask it to, as its own handlers do.
        const redraw = () => (component as unknown as { changeDetector: { markForCheck(): void } }).changeDetector.markForCheck()
        // One game played: nothing to order, so no hint.
        if (!component.meetData) throw new Error('no night')
        component.meetData.playedGames = [30]
        redraw()
        await settle()
        expect(element.querySelector('[data-testid="played-order-hint"]')).toBeNull()

        // Once the night is over, the list keeps its order and the hint goes.
        component.meetData.playedGames = [30, 10, 20]
        component.meetData.status = 'completed'
        redraw()
        await settle()
        expect(titles()).toEqual(['Cascadia', 'Azul', 'Brass'])
        expect(element.querySelector('[data-testid="played-order-hint"]')).toBeNull()
    })

    it('holds the place of the games and people in the shape of the night while its group loads (#260)', async () => {
        const answer = new Subject<Group>()
        const { text, header, settle } = await setup({ list: [], loading: true }, { group: answer })
        // Past the 150 ms in which `<app-async>` shows nothing.
        await new Promise((resolve) => setTimeout(resolve, 200))
        await settle()

        const body = () => document.querySelector('[data-testid="session-body-skeleton"]')
        expect(body()).not.toBeNull()
        // A planned night with nothing played and nothing shortlisted, one person invited.
        expect(body()?.querySelector('[data-testid="played-games-skeleton"]')).toBeNull()
        expect(body()?.querySelectorAll('[data-testid="shortlist-skeleton"] li')).toHaveLength(0)
        expect(body()?.querySelectorAll('[data-testid="people-skeleton"] li')).toHaveLength(1)
        expect(header()?.querySelector('[data-testid="session-actions-skeleton"]')).not.toBeNull()
        expect(text()).toContain('Loading session…')

        answer.next(group(7, 'Thursday group'))
        answer.complete()
        await new Promise((resolve) => setTimeout(resolve, 350))
        await settle()

        expect(body()).toBeNull()
        expect(header()?.querySelector('[data-testid="session-actions-skeleton"]')).toBeNull()
    })

    it('uses the group already listed, asking for nothing more', async () => {
        const { component, api } = await setup({ list: [group(7, 'Thursday group')] })

        expect(api.getGroupOverview).not.toHaveBeenCalled()
        expect(component.loaded).toBe(true)
    })

    it('asks for the night’s group alone when it is not listed, as for a group just joined', async () => {
        const { component, api } = await setup({ list: [group(8, 'Sunday group')] })

        expect(api.getGroupOverview).toHaveBeenCalledWith(1, 7)
        expect(component.loaded).toBe(true)
        expect(component.groupData?.name).toBe('Thursday group')
    })

    it('loads the night even when your groups failed to load', async () => {
        const { component, api, text } = await setup({ list: [], error: true })

        expect(api.getSessionDetailsById).toHaveBeenCalledTimes(1)
        expect(api.getGroupOverview).toHaveBeenCalledWith(1, 7)
        expect(component.loaded).toBe(true)
        expect(text()).not.toContain('This session could not be loaded.')
    })

    it('keeps the night on screen when only its group answers 404: the night is there, so it is not "not available"', async () => {
        const goneGroup = throwError(() => new HttpErrorResponse({ status: 404, url: '/dashboard/users/1/group-overviews/7' }))
        const { component, text, header } = await setup({ list: [] }, { group: goneGroup })

        expect(component.notFound()).toBe(false)
        expect(component.loadError()).toBe(false)
        expect(component.detailsState().status).toBe('error')
        expect(header()).not.toBeNull()
        expect(text()).not.toContain('This game night is not available.')
    })

    it('keeps the header when the night’s group could not be loaded, says so under it, and Retry asks for both again', async () => {
        const { component, api, text, header, retry, settle, refreshUserGroups } = await setup({ list: [] }, { group: down() })

        // The night arrived: its header stays, and the failure is said where the games and people go (#260).
        expect(component.loadError()).toBe(false)
        expect(component.detailsState().status).toBe('error')
        expect(header()?.textContent).toContain('Dec')
        expect(header()?.querySelector('[data-testid="stat-placeholder"]')).toBeNull()
        expect(text()).toContain('The games and people of this game night could not be loaded.')
        expect(text()).not.toContain('This session could not be loaded.')
        expect(text()).not.toContain('Loading session…')

        api.getGroupOverview.mockReturnValue(of(group(7, 'Thursday group')))
        retry()?.click()
        await settle()

        expect(api.getSessionDetailsById).toHaveBeenCalledTimes(2)
        expect(api.getGroupOverview).toHaveBeenCalledTimes(2)
        expect(refreshUserGroups).not.toHaveBeenCalled()
        expect(component.loaded).toBe(true)
        expect(component.loadError()).toBe(false)
    })

    it('heads the page that could not load, so it has a heading', async () => {
        const { fixture } = await setup({ list: [group(7, 'Thursday group')] }, { details: down() })

        const alert = (fixture.nativeElement as HTMLElement).querySelector('[role="alert"]')
        expect(alert?.querySelector('h1')?.textContent?.trim()).toBe('This session could not be loaded.')
    })

    it('says a night that is not there for you is not available, with a way to your nights and no Retry', async () => {
        const missing = throwError(() => new HttpErrorResponse({ status: 404, url: '/sessions/59' }))
        const { component, fixture, text, retry, api } = await setup({ list: [group(7, 'Thursday group')] }, { details: missing })
        const alert = (fixture.nativeElement as HTMLElement).querySelector('[role="alert"]')

        expect(component.notFound()).toBe(true)
        expect(component.loadError()).toBe(false)
        expect(alert?.querySelector('h1')?.textContent?.trim()).toBe('This game night is not available.')
        expect(alert?.querySelector('a')?.getAttribute('href')).toBe('/play/upcoming-sessions')
        expect(text()).not.toContain('Check your connection')
        expect(retry()).toBeUndefined()
        expect(api.getGroupOverview).not.toHaveBeenCalled()
    })

    it('asks for the night’s group afresh on Retry, even when it is listed', async () => {
        const { component, api, retry, settle } = await setup({ list: [group(7, 'Thursday group')] }, { details: down() })
        expect(component.loadError()).toBe(true)
        expect(api.getGroupOverview).not.toHaveBeenCalled()

        api.getSessionDetailsById.mockReturnValue(of(night()))
        retry()?.click()
        await settle()

        expect(api.getGroupOverview).toHaveBeenCalledWith(1, 7)
        expect(component.loaded).toBe(true)
    })

    it('shows the night when only its plays fail, with their own Retry', async () => {
        const { component, text } = await setup({ list: [group(7, 'Thursday group')] }, { recording: down() })

        expect(component.loaded).toBe(true)
        expect(component.recordingError).toBe(true)
        expect(text()).toContain('Individual plays could not be loaded.')
    })

    it('keeps a loaded night on screen when a later groups refresh fails, and never loads it again', async () => {
        const { component, api, text, groupsAnswer } = await setup({ list: [group(7, 'Thursday group')] })
        expect(component.loaded).toBe(true)

        startGroupsLoad()
        await groupsAnswer({ list: [], error: true })
        startGroupsLoad()
        await groupsAnswer({ list: [group(7, 'Thursday group')] })

        expect(component.loadError()).toBe(false)
        expect(component.loaded).toBe(true)
        expect(text()).not.toContain('This session could not be loaded.')
        expect(api.getSessionDetailsById).toHaveBeenCalledTimes(1)
    })

    it('ignores the plays of an older load that answer after a newer one', async () => {
        const late = new Subject<unknown>()
        const { component, api, settle } = await setup({ list: [group(7, 'Thursday group')] }, { recording: late })
        // The night and its group are shown; the plays have their own placeholder (#260).
        expect(component.loaded).toBe(true)
        expect(component.recordingState().status).toBe('loading')

        const fresh = { sessionId: 59, revision: 2, games: [] }
        api.getSessionRecording.mockReturnValue(of(fresh))
        component.retryLoad()
        await settle()
        expect(component.loaded).toBe(true)
        expect(component.recording).toEqual(fresh)

        late.error(new Error('Board Vault could not be reached'))
        await settle()

        expect(component.recording).toEqual(fresh)
        expect(component.recordingError).toBe(false)
    })

    describe('the plays after a change to the night', () => {
        const play = (winner: boolean) => ({
            gameId: 42,
            participantIds: [1],
            results: winner ? [{ accountId: 1, isWinner: true, score: null }] : [],
        })
        const plays = (revision: number, winner: boolean) => of({ sessionId: 59, revision, games: [play(winner)] })
        const played = (status: 'active' | 'completed') =>
            of({
                ...night(),
                status,
                attendeeStatuses: [{ accountId: 1, rsvpStatus: 'accepted' as const, attendanceStatus: 'attended' as const }],
                playedGames: [42],
                playedGameParticipants: [{ gameId: 42, participantIds: [1] }],
                gameResults: [],
            })
        const open = async (status: 'active' | 'completed') => {
            const night = await setup({ list: [group(7, 'Thursday group')] }, { details: played(status), recording: plays(1, false) })
            const saves = {
                updateGameResults: vi.fn(() =>
                    of({ gameId: 42, results: [{ accountId: 1, groupPersonId: null, isWinner: true, score: null }] }),
                ),
                updateSessionStatus: vi.fn(() => of({ sessionId: 59, status: 'completed', sessionDate: '2026-12-14T17:00:00.000Z' })),
                changeSessionAttendance: vi.fn(() => played(status)),
                savePlayResults: vi.fn(() => plays(9, true)),
            }
            Object.assign(night.api, saves)
            night.api.getSessionRecording.mockClear()
            return { ...night, saves }
        }

        it('keeps the winner marked while the night was live once it is finished', async () => {
            const { fixture, component, api, saves, settle } = await open('active')
            component.startEditingResults(42)
            component.toggleDraftWinner('a1')
            await component.saveResults()
            expect(saves.updateGameResults).toHaveBeenCalledTimes(1)
            // Its plays are not on screen while it is live: nothing more to read.
            expect(api.getSessionRecording).not.toHaveBeenCalled()

            const answer = new Subject<unknown>()
            api.getSessionRecording.mockReturnValue(answer)
            const finished = component.updateStatus('completed')
            await settle()
            // Finished only once its plays are read, so the winner never drops out of sight.
            expect(component.meetData?.status).toBe('active')
            answer.next({ sessionId: 59, revision: 5, games: [play(true)] })
            answer.complete()
            await finished
            fixture.changeDetectorRef.markForCheck()
            await settle()

            expect(component.meetData?.status).toBe('completed')
            expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="played-games"]')?.textContent).toContain('Winner')
        })

        it('saves results with the revision left by the change just before', async () => {
            const { component, api, saves } = await open('completed')
            const answer = new Subject<unknown>()
            api.getSessionRecording.mockReturnValue(answer)

            await component.toggleAttendance(1)
            component.beginRoundResults(0)
            const saved = component.saveRoundResults()
            answer.next({ sessionId: 59, revision: 4, games: [play(false)] })
            answer.complete()
            await saved

            expect(saves.savePlayResults).toHaveBeenCalledWith(59, 0, expect.objectContaining({ revision: 4 }))
            expect(component.actionError()).toBeNull()
        })

        it('does not take a newer revision when someone else changed the play being filled in', async () => {
            const { component, api, saves } = await open('completed')
            component.beginRoundResults(0)
            api.getSessionRecording.mockReturnValue(plays(4, true))

            await component.toggleAttendance(1)
            await component.saveRoundResults()

            expect(saves.savePlayResults).toHaveBeenCalledWith(59, 0, expect.objectContaining({ revision: 1 }))
        })

        it('holds back a change to that play on Retry too, and shows it once the form is closed', async () => {
            const { component, api, saves, settle } = await open('completed')
            component.beginRoundResults(0)
            api.getSessionRecording.mockReturnValue(down())
            await component.toggleAttendance(1)
            await settle()
            expect(component.recordingError).toBe(true)

            api.getSessionRecording.mockReturnValue(plays(4, true))
            await component.loadRecordingDetails()
            await component.saveRoundResults()
            expect(saves.savePlayResults).toHaveBeenCalledWith(59, 0, expect.objectContaining({ revision: 1 }))

            component.beginRoundResults(0)
            component.cancelRoundResults()
            await settle()
            expect(component.resultPlay).toBeNull()
            expect(component.recording?.revision).toBe(4)
        })

        it('saves on the second try when only the revision had moved on', async () => {
            const { component, api, saves, settle } = await open('completed')
            api.getSessionRecording.mockReturnValue(plays(4, false))
            saves.savePlayResults.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 409 })) as never)
            component.beginRoundResults(0)
            await component.saveRoundResults()
            await settle()
            expect(component.actionError()).not.toBeNull()
            expect(component.resultPlay).toBe(0)

            await component.saveRoundResults()
            expect(saves.savePlayResults).toHaveBeenLastCalledWith(59, 0, expect.objectContaining({ revision: 4 }))
        })

        it('shows results saved while the night was being finished, whichever read answers last', async () => {
            const { component, api, settle } = await open('active')
            const first = new Subject<unknown>()
            const second = new Subject<unknown>()
            api.getSessionRecording.mockReturnValueOnce(first).mockReturnValueOnce(second)
            const finished = component.updateStatus('completed')
            await settle()
            component.startEditingResults(42)
            component.toggleDraftWinner('a1')
            await component.saveResults()
            expect(api.getSessionRecording).toHaveBeenCalledTimes(2)

            second.next({ sessionId: 59, revision: 7, games: [play(true)] })
            second.complete()
            await settle()
            first.next({ sessionId: 59, revision: 5, games: [play(false)] })
            first.complete()
            await finished

            expect(component.recording?.revision).toBe(7)
        })

        it('drops plays it could not read again, says so, and shows them on Retry', async () => {
            const { component, api, settle } = await open('completed')
            api.getSessionRecording.mockReturnValue(down())
            await component.toggleAttendance(1)
            await settle()
            expect(component.recording).toBeNull()
            expect(component.recordingError).toBe(true)

            api.getSessionRecording.mockReturnValue(plays(6, true))
            await component.loadRecordingDetails()
            expect(component.recording?.revision).toBe(6)
            expect(component.recordingError).toBe(false)
        })
    })

    it('builds the reviews afresh on Retry, without those of someone who has left since', async () => {
        const reviewed = group(7, 'Thursday group')
        const withReview = {
            ...reviewed,
            members: reviewed.members.map((member) => ({
                ...member,
                reviews: [{ accountId: 1, gameId: 5, review: 8, reviewDate: '2026-01-01' }],
            })),
        } as unknown as Group
        const { component, api, settle } = await setup({ list: [withReview] })
        expect(component.avgReviewsIndex[5]).toBe(8)

        api.getGroupOverview.mockReturnValue(of({ ...reviewed, members: [] }))
        component.retryLoad()
        await settle()

        expect(component.loaded).toBe(true)
        expect(component.avgReviewsIndex[5]).toBeUndefined()
        expect(component.gameReviews).toEqual({})
    })

    it('applies nothing that arrives after leaving the page', async () => {
        const details = new Subject<MeetWithAttendeesAndGamesType>()
        const { fixture, component, api } = await setup({ list: [group(7, 'Thursday group')] }, { details })

        fixture.destroy()
        details.next(night())
        details.complete()
        await new Promise((resolve) => setTimeout(resolve))

        expect(component.meetData).toBeNull()
        expect(api.getGroupPeople).not.toHaveBeenCalled()
    })
})
