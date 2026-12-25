import { HttpContext, HttpErrorResponse } from '@angular/common/http'
import type { DestroyRef } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { firstValueFrom, type Observable, of, Subject, throwError } from 'rxjs'
import { Api } from '../../api/api'
import type { UserType } from '../../api/api.types'
import { ToastService } from '../../components/toast/toast.service'
import { FRESH_FOR_MS } from '../async/resource-cache'
import { RETRY_READ } from '../interceptors/resilience.interceptor'
import { ConnectivityService } from './connectivity.service'
import { DataService, type UserDataKey } from './data.service'

const EVERY_LIST: ReadonlyArray<UserDataKey> = [
    'games',
    'groups',
    'groupInvitations',
    'notifications',
    'invitations',
    'reviews',
    'meets',
    'history',
    'historySummary',
    'wishlist',
    'collectionActivity',
    'proposals',
    'proposalStats',
    'stats',
]

/** A page, or a component, that can be closed: `destroy` runs what it asked to run on destroy. */
function fakePage() {
    const callbacks: Array<() => void> = []
    const ref = {
        onDestroy: (callback: () => void) => {
            callbacks.push(callback)
            return () => undefined
        },
    } as unknown as DestroyRef
    return {
        ref,
        destroy: () => {
            for (const callback of callbacks.splice(0)) callback()
        },
    }
}

/** A page that shows every list stays open: they all load at sign-in, as before lists loaded when shown (#263). */
function showEverything(service: DataService): void {
    service.use(EVERY_LIST, fakePage().ref)
}

describe('DataService account refresh', () => {
    const user: UserType = {
        id: 1,
        email: 'organizer+clerk_test@example.com',
        username: 'organizer',
        displayName: 'Organizer',
        avatar: { backgroundColor: '#3B82F6', iconName: 'person-fill', emoji: null, type: 'icon', initials: 'OR' },
        createdAt: '2026-09-01T10:00:00.000Z',
    }

    const setup = (
        answer: () => ReturnType<Api['getUserById']>,
        sync: () => ReturnType<Api['syncFromClerk']> = () => of({ username: 'unchanged', email: 'unchanged' }),
    ) => {
        const getUserById = vi.fn(answer)
        const syncFromClerk = vi.fn(sync)
        // Every other read the service starts for a signed-in user answers empty.
        const api = new Proxy(
            {},
            { get: (_target, name) => (name === 'getUserById' ? getUserById : name === 'syncFromClerk' ? syncFromClerk : () => of([])) },
        )

        TestBed.configureTestingModule({ providers: [{ provide: Api, useValue: api }] })
        const service = TestBed.inject(DataService)
        service.currentUser.set(structuredClone(user))
        TestBed.tick()
        return { service, getUserById, syncFromClerk }
    }

    it('takes the username the server has now', async () => {
        const { service, getUserById } = setup(() => of({ ...user, username: 'organizer2' }))

        await service.refreshCurrentUser()

        expect(getUserById).toHaveBeenCalledWith(1)
        expect(service.currentUser()?.username).toBe('organizer2')
    })

    it('keeps the same user object when nothing changed, so nothing reloads', async () => {
        const { service } = setup(() => of({ ...user }))
        const before = service.currentUser()

        await service.refreshCurrentUser()

        expect(service.currentUser()).toBe(before)
    })

    it('keeps what it has when the read fails', async () => {
        const { service } = setup(() => throwError(() => new Error('offline')))
        const before = service.currentUser()

        await expect(service.refreshCurrentUser()).resolves.toBeUndefined()

        expect(service.currentUser()).toBe(before)
    })

    it('copies from Clerk, then takes the new username', async () => {
        const { service, syncFromClerk } = setup(
            () => of({ ...user, username: 'organizer2' }),
            () => of({ username: 'updated', email: 'unchanged' }),
        )

        await expect(service.syncFromClerk()).resolves.toEqual({ username: 'updated', email: 'unchanged' })

        expect(syncFromClerk).toHaveBeenCalledTimes(1)
        expect(service.currentUser()?.username).toBe('organizer2')
    })

    it('reads nothing again when Clerk had nothing new to copy', async () => {
        const { service, getUserById } = setup(
            () => of({ ...user }),
            () => of({ username: 'taken', email: 'unchanged' }),
        )

        await expect(service.syncFromClerk()).resolves.toEqual({ username: 'taken', email: 'unchanged' })

        expect(getUserById).not.toHaveBeenCalled()
    })

    it('answers null when the copy fails', async () => {
        const { service } = setup(
            () => of({ ...user }),
            () => throwError(() => new Error('offline')),
        )

        await expect(service.syncFromClerk()).resolves.toBeNull()
    })
})

describe('DataService answering a session', () => {
    it('updates the answer in the session list and confirms it', async () => {
        const updateSessionRsvp = vi.fn(() => of({ sessionId: 21, rsvpStatus: 'declined' as const }))
        const api = new Proxy({}, { get: (_target, name) => (name === 'updateSessionRsvp' ? updateSessionRsvp : () => of([])) })
        TestBed.configureTestingModule({ providers: [{ provide: Api, useValue: api }] })
        const service = TestBed.inject(DataService)
        const session = {
            groupId: 7,
            createdBy: 1,
            meetDate: '2026-10-09T17:00:00.000Z',
            isConfirmed: false,
            status: 'scheduled' as const,
            timezone: 'UTC',
            notes: null,
            myRsvpStatus: 'pending' as const,
            gamesToBring: [],
        }
        service.userMeets.set([
            { ...session, id: 21 },
            { ...session, id: 22 },
        ])

        await firstValueFrom(service.answerSession(21, 'declined'))

        expect(updateSessionRsvp).toHaveBeenCalledWith(21, { rsvpStatus: 'declined' })
        expect(service.userMeets().map((meet) => meet.myRsvpStatus)).toEqual(['declined', 'pending'])
    })
})

describe('DataService inbox', () => {
    const notification = (id: number, isRead = false) => ({
        id,
        accountId: 1,
        type: 'user_joined_group',
        message: `Note ${id}`,
        createdAt: '2026-10-15T18:19:05.000Z',
        isRead,
        data: { account: 2, group: 10 },
    })

    const setup = (api: Record<string, unknown>) => {
        const toast = { success: vi.fn(), error: vi.fn() }
        const fake = new Proxy(api, { get: (target, name) => (name in target ? target[name as string] : () => of([])) })
        TestBed.configureTestingModule({
            providers: [
                { provide: Api, useValue: fake },
                { provide: ToastService, useValue: toast },
            ],
        })
        const service = TestBed.inject(DataService)
        showEverything(service)
        return { service, toast }
    }

    it('marks the rest read when one fails, drops one deleted elsewhere, and says how many failed', () => {
        const updateNotification = vi.fn((id: number) =>
            id === 2 ? throwError(() => ({ status: 500 })) : id === 3 ? throwError(() => ({ status: 404 })) : of({ success: true }),
        )
        const { service, toast } = setup({ updateNotification })
        service.userNotifications.set([notification(1), notification(2), notification(3), notification(4, true)])

        service.markAllNotificationsRead()

        expect(updateNotification).toHaveBeenCalledTimes(3)
        expect(service.userNotifications().map((item) => [item.id, item.isRead])).toEqual([
            [1, true],
            [2, false],
            [4, true],
        ])
        expect(toast.error).toHaveBeenCalledWith('1 notification could not be marked as read')
        expect(toast.success).not.toHaveBeenCalled()
    })

    it('counts several failures in the plural', () => {
        const { service, toast } = setup({ updateNotification: vi.fn(() => throwError(() => ({ status: 500 }))) })
        service.userNotifications.set([notification(1), notification(2)])

        service.markAllNotificationsRead()

        expect(toast.error).toHaveBeenCalledWith('2 notifications could not be marked as read')
    })

    it('says all were marked when none failed', () => {
        const { service, toast } = setup({ updateNotification: vi.fn(() => of({ success: true })) })
        service.userNotifications.set([notification(1), notification(2)])

        service.markAllNotificationsRead()

        expect(service.userNotifications().every((item) => item.isRead)).toBe(true)
        expect(toast.success).toHaveBeenCalledWith('All notifications marked as read')
    })

    it('leaves retrying quiet refreshes to the next refresh, but lets the first load be tried again (#240)', () => {
        const api = {
            getUserNotifications: vi.fn((_id: number, _context?: HttpContext) => of([])),
            getUserInvitations: vi.fn((_id: number, _context?: HttpContext) => of([])),
            getUserMeets: vi.fn((_id: number, _context?: HttpContext) => of([])),
        }
        const { service } = setup(api)
        service.currentUser.set({ id: 1 } as never)
        TestBed.tick()
        const retried = (mock: (typeof api)['getUserMeets']) => mock.mock.calls.map(([, context]) => context?.get(RETRY_READ) ?? true)

        service.refreshSharedActivity(true)

        for (const mock of [api.getUserNotifications, api.getUserInvitations, api.getUserMeets]) {
            expect(retried(mock).at(-1)).toBe(false)
        }
        // The loads at sign-in show an error when they fail, so they keep the one retry.
        expect(retried(api.getUserNotifications)[0]).toBe(true)
    })

    it('counts an arrival only when a look brings an unread notification or invitation it did not have', () => {
        let answer = [notification(1)]
        const { service } = setup({ getUserNotifications: vi.fn(() => of(answer)), getUserInvitations: vi.fn(() => of([])) })
        service.currentUser.set({ id: 1 } as never)
        TestBed.tick()
        expect(service.inboxArrivals()).toBe(0)

        service.refreshInbox()
        expect(service.inboxArrivals()).toBe(0)

        answer = [notification(1), notification(2)]
        service.refreshInbox()
        expect(service.inboxArrivals()).toBe(1)

        // Something new that is already read is not news.
        answer = [notification(1), notification(2), notification(3, true)]
        service.refreshInbox()
        expect(service.inboxArrivals()).toBe(1)
    })

    it('counts an unread notification that came back updated, and shows what it says now', () => {
        let answer = [notification(1)]
        const { service } = setup({ getUserNotifications: vi.fn(() => of(answer)), getUserInvitations: vi.fn(() => of([])) })
        service.currentUser.set({ id: 1 } as never)
        TestBed.tick()

        answer = [{ ...notification(1), message: 'Ana added Catan and Azul to their shelf.', createdAt: '2026-10-15T18:25:00.000Z' }]
        service.refreshInbox()

        expect(service.inboxArrivals()).toBe(1)
        expect(service.userNotifications()[0]?.message).toBe('Ana added Catan and Azul to their shelf.')

        // The same answer again is not news.
        service.refreshInbox()
        expect(service.inboxArrivals()).toBe(1)
    })

    it('ignores a look still on its way once the person reads something meanwhile', () => {
        const pending = new Subject<Array<ReturnType<typeof notification>>>()
        const { service } = setup({
            getUserNotifications: vi.fn(() => of([notification(1)])),
            getUserInvitations: vi.fn(() => of([])),
            updateNotification: vi.fn(() => of({ success: true })),
        })
        service.currentUser.set({ id: 1 } as never)
        TestBed.tick()
        ;(TestBed.inject(Api) as unknown as { getUserNotifications: ReturnType<typeof vi.fn> }).getUserNotifications.mockReturnValue(
            pending,
        )

        service.refreshInbox()
        service.updateNotification(1, { announce: false })
        pending.next([notification(1)])

        expect(service.userNotifications()[0]?.isRead).toBe(true)
    })

    it('reloads the inbox quietly, and keeps what is shown when a read fails', () => {
        const getUserNotifications = vi.fn(() => of([notification(9)]))
        const getUserInvitations = vi.fn<() => ReturnType<Api['getUserInvitations']>>(() => of([]))
        const { service, toast } = setup({ getUserNotifications, getUserInvitations })
        service.currentUser.set({ id: 1 } as never)
        TestBed.tick()
        service.userInvitations.set([{ id: 5 }] as never)
        // From here on the invitations read fails; the first load above went through.
        getUserInvitations.mockImplementation(() => throwError(() => new Error('offline')))
        toast.error.mockClear()

        service.refreshInbox()

        expect(service.userNotifications().map((item) => item.id)).toEqual([9])
        expect(service.userInvitations()).toEqual([{ id: 5 }])
        expect(toast.error).not.toHaveBeenCalled()
    })

    // #385: a reviewed proposal's "waiting for review" entry turns into a game, moves, or leaves; the lists follow together.
    it('reads your proposals, shelf and wishlist again when a look brings a proposal review', () => {
        let answer: Array<ReturnType<typeof notification>> = [notification(1)]
        const api = {
            getUserNotifications: vi.fn(() => of(answer)),
            getUserInvitations: vi.fn(() => of([])),
            getUserProposals: vi.fn(() => of([])),
            getUserGames: vi.fn(() => of([])),
            getUserWishlist: vi.fn(() => of([])),
        }
        const { service } = setup(api)
        service.currentUser.set({ id: 1 } as never)
        TestBed.tick()
        const calls = () => [api.getUserProposals, api.getUserGames, api.getUserWishlist].map((mock) => mock.mock.calls.length)
        const before = calls()

        // Something else arriving reads nothing again.
        answer = [notification(1), notification(2)]
        service.refreshInbox()
        expect(calls()).toEqual(before)

        answer = [...answer, { ...notification(3), type: 'game_proposal_rejected', data: { gameTitle: 'Azul 2', proposalId: 4 } as never }]
        service.refreshInbox()
        expect(calls()).toEqual(before.map((count) => count + 1))

        // The same review again is not news.
        service.refreshInbox()
        expect(calls()).toEqual(before.map((count) => count + 1))
    })
})

describe('DataService while Board Vault cannot be reached (#241)', () => {
    const unavailable = () => throwError(() => new HttpErrorResponse({ status: 503, statusText: 'Service Unavailable' }))

    /** Every read answers empty except those in `failing`, which answer 503 while `down.value` is true. */
    const setup = (failing: Array<string>, extra: Record<string, unknown> = {}) => {
        const down = { value: true }
        const calls: Record<string, number> = {}
        const toast = { success: vi.fn(), error: vi.fn() }
        const fake = new Proxy(extra, {
            get: (target, name) => {
                const key = name as string
                if (key in target) return target[key]
                return () => {
                    calls[key] = (calls[key] ?? 0) + 1
                    return failing.includes(key) && down.value ? unavailable() : of([])
                }
            },
        })
        TestBed.configureTestingModule({
            providers: [
                { provide: Api, useValue: fake },
                { provide: ToastService, useValue: toast },
            ],
        })
        const service = TestBed.inject(DataService)
        showEverything(service)
        const connectivity = TestBed.inject(ConnectivityService)
        const signIn = (id = 1) => {
            service.currentUser.set({ id } as never)
            TestBed.tick()
        }
        return { service, connectivity, toast, calls, down, signIn }
    }

    const allLists = [
        'getUserGames',
        'getGroupOverviews',
        'getUserNotifications',
        'getUserInvitations',
        'getUserReviews',
        'getUserMeets',
        'getUserGamesHistory',
        'getUserHistorySummary',
        'getUserWishlist',
        'getUserCollectionActivity',
        'getUserProposals',
        'getUserProposalStats',
        'getUserStats',
    ]

    it('keeps the latest page of history and the totals, and reads both again when the history changes (#252)', () => {
        const page = { entries: [{ meetData: { id: 4 } }], hasMore: true }
        const summary = { nights: 30, gamesPlayed: 41, uniqueGames: 9, people: 6, mostPlayed: null, myMostPlayed: [] }
        const extra = { getUserGamesHistory: vi.fn(() => of(page)), getUserHistorySummary: vi.fn(() => of(summary)) }
        const { service, signIn } = setup([], extra)

        signIn()

        expect(service.userHistory()).toEqual(page.entries)
        expect(service.userHistorySummary()).toEqual(summary)

        service.groupHistoryByGroupId.set({ 7: [] })
        service.refreshUserHistory()

        expect(service.userHistoryRevision()).toBe(1)
        // A group's page reads its nights again too.
        expect(service.groupHistoryByGroupId()).toEqual({})
        expect(extra.getUserGamesHistory).toHaveBeenCalledTimes(2)
        expect(extra.getUserHistorySummary).toHaveBeenCalledTimes(2)
    })

    it('says when the history totals fail, and reads them again on Try again', () => {
        const { service, connectivity, toast, calls, down, signIn } = setup(['getUserHistorySummary'])

        signIn()

        expect(service.userHistorySummaryState().status === 'error').toBe(true)
        expect(toast.error).toHaveBeenCalledWith('Your game night totals could not load')

        down.value = false
        connectivity.retry()

        expect(calls['getUserHistorySummary']).toBe(2)
        expect(service.userHistorySummaryState().status === 'error').toBe(false)
    })

    it('still toasts a list that failed while Board Vault is reachable', () => {
        const { toast, signIn } = setup(['getUserGames'])

        signIn()

        expect(toast.error).toHaveBeenCalledTimes(1)
        expect(toast.error).toHaveBeenCalledWith('Error retrieving user games')
    })

    it('shows no toast stack when every list fails during an outage: the banner says it', () => {
        const { service, connectivity, toast, signIn } = setup(allLists)
        connectivity.reportUnreachable()

        signIn()

        expect(toast.error).not.toHaveBeenCalled()
        // Each list still knows it failed, so its page can say so in place.
        expect(service.userGamesState().status === 'error').toBe(true)
        expect(service.userGroupsState().status === 'error').toBe(true)
        expect(service.userStatsState().status === 'error').toBe(true)
    })

    it('leaves out the toast for a group’s invitations during an outage', () => {
        const { connectivity, toast, signIn } = setup(['getGroupInvitations'], {
            getGroupOverviews: () => of([{ id: 10, name: 'Friday Crew', createdBy: 1, members: [] }]),
        })
        connectivity.reportUnreachable()

        signIn()

        expect(toast.error).not.toHaveBeenCalled()
    })

    it('loads what failed again on Try again, and nothing that loaded', () => {
        const { service, connectivity, calls, down, signIn } = setup(['getUserGames', 'getUserStats'])
        connectivity.reportUnreachable()
        signIn()
        expect(service.userGamesState().status === 'error').toBe(true)
        down.value = false

        connectivity.retry()

        expect(calls['getUserGames']).toBe(2)
        expect(calls['getUserStats']).toBe(2)
        expect(calls['getUserReviews']).toBe(1)
        expect(service.userGamesState().status === 'error').toBe(false)
        expect(service.userStatsState().status === 'error').toBe(false)
        // The quiet refresh always asks, so Try again also finds out whether Board Vault answers.
        expect(calls['getUserMeets']).toBe(2)
    })

    it('loads only that group’s invitations again, not the groups', () => {
        const { connectivity, calls, down, signIn } = setup(['getGroupInvitations'], {
            getGroupOverviews: vi.fn(() => of([{ id: 10, name: 'Friday Crew', createdBy: 1, members: [] }])),
        })
        signIn()
        down.value = false

        connectivity.retry()

        expect(calls['getGroupInvitations']).toBe(2)
    })

    it('keeps trying what still fails, without repeating anything else', () => {
        const { connectivity, calls, signIn } = setup(['getUserGames'])
        connectivity.reportUnreachable()
        signIn()

        connectivity.retry()
        connectivity.retry()

        expect(calls['getUserGames']).toBe(3)
        expect(calls['getUserStats']).toBe(1)
    })

    it('does not reload a list that loaded again by other means since it failed', () => {
        const { service, connectivity, calls, down, signIn } = setup(['getUserStats'])
        signIn()
        down.value = false
        service.refreshUserStats()

        connectivity.retry()

        expect(calls['getUserStats']).toBe(2)
    })

    it('forgets what failed for one person once another signs in', () => {
        const { connectivity, calls, down, signIn } = setup(['getUserGames'])
        signIn(1)
        down.value = false
        signIn(2)

        connectivity.retry()

        // Sign-in for each person, and no reload for the first one.
        expect(calls['getUserGames']).toBe(2)
    })

    it('does nothing on Try again when nobody is signed in', () => {
        const { connectivity, calls } = setup(allLists)

        connectivity.retry()

        expect(Object.keys(calls)).toEqual([])
    })
})

describe('DataService saving the profile (#242)', () => {
    const user: UserType = {
        id: 1,
        email: 'organizer+clerk_test@example.com',
        username: 'organizer',
        displayName: 'Organizer',
        avatar: { backgroundColor: '#3B82F6', iconName: 'person-fill', emoji: null, type: 'icon', initials: 'OR' },
        createdAt: '2026-09-01T10:00:00.000Z',
    }
    const group = {
        id: 4,
        members: [
            { id: 1, displayName: 'Organizer', avatar: user.avatar },
            { id: 2, displayName: 'Friend', avatar: user.avatar },
        ],
    }

    const setup = (update: () => ReturnType<Api['updateUser']>, read: () => ReturnType<Api['getUserById']>) => {
        const updateUser = vi.fn(update)
        const getUserById = vi.fn(read)
        const api = new Proxy(
            {},
            { get: (_target, name) => (name === 'updateUser' ? updateUser : name === 'getUserById' ? getUserById : () => of([])) },
        )
        TestBed.configureTestingModule({ providers: [{ provide: Api, useValue: api }] })
        const service = TestBed.inject(DataService)
        const toast = TestBed.inject(ToastService)
        service.currentUser.set(structuredClone(user))
        TestBed.tick()
        service.userGroups.set([structuredClone(group)] as unknown as ReturnType<DataService['userGroups']>)
        const success = vi.spyOn(toast, 'success')
        const error = vi.spyOn(toast, 'error')
        return { service, updateUser, getUserById, success, error }
    }

    it('resolves once saved, with the account and its place in each group updated', async () => {
        const { service, updateUser, success } = setup(
            () => of({ success: true }),
            () => of({ ...user, displayName: 'Host' }),
        )

        await service.updateCurrentUserData({ displayName: 'Host' })

        expect(updateUser).toHaveBeenCalledWith(1, { displayName: 'Host' })
        expect(service.currentUser()?.displayName).toBe('Host')
        expect(service.userGroups()[0]?.members.map((member) => member.displayName)).toEqual(['Host', 'Friend'])
        expect(success).toHaveBeenCalledTimes(1)
    })

    it('rejects when not saved, and changes nothing or toasts: the caller says it next to its control', async () => {
        const { service, getUserById, success, error } = setup(
            () => throwError(() => new HttpErrorResponse({ status: 503 })),
            () => of(user),
        )
        const before = service.currentUser()
        const groupsBefore = service.userGroups()

        await expect(service.updateCurrentUserData({ displayName: 'Host' })).rejects.toBeInstanceOf(HttpErrorResponse)

        expect(service.currentUser()).toBe(before)
        expect(service.userGroups()).toBe(groupsBefore)
        expect(getUserById).not.toHaveBeenCalled()
        expect(success).not.toHaveBeenCalled()
        expect(error).not.toHaveBeenCalled()
    })

    it('applies the change as sent when it was saved but could not be read back', async () => {
        const { service } = setup(
            () => of({ success: true }),
            () => throwError(() => new HttpErrorResponse({ status: 503 })),
        )
        const avatar = { ...user.avatar, backgroundColor: '#10B981' }

        await service.updateCurrentUserData({ avatar })

        expect(service.currentUser()).toMatchObject({ displayName: 'Organizer', avatar })
        expect(service.userGroups()[0]?.members[0]?.avatar).toEqual(avatar)
    })

    it('applies it to the account as read meanwhile, when it was saved but could not be read back', async () => {
        const answer = new Subject<{ success: true }>()
        const { service } = setup(
            () => answer,
            () => throwError(() => new HttpErrorResponse({ status: 503 })),
        )

        const saving = service.updateCurrentUserData({ displayName: 'Host' })
        service.currentUser.update((current) => current && { ...current, username: 'organizer-2' })
        answer.next({ success: true })
        answer.complete()
        await saving

        expect(service.currentUser()).toMatchObject({ username: 'organizer-2', displayName: 'Host' })
    })

    it('does not put the saved account back when someone else signed in meanwhile', async () => {
        const answer = new Subject<{ success: true }>()
        const { service } = setup(
            () => answer,
            () => of({ ...user, displayName: 'Host' }),
        )

        const saving = service.updateCurrentUserData({ displayName: 'Host' })
        service.currentUser.set(null)
        answer.next({ success: true })
        answer.complete()
        await saving

        expect(service.currentUser()).toBeNull()
    })

    it('rejects without a request when nobody is signed in', async () => {
        const { service, updateUser } = setup(
            () => of({ success: true }),
            () => of(user),
        )
        service.currentUser.set(null)

        await expect(service.updateCurrentUserData({ displayName: 'Host' })).rejects.toThrow()
        expect(updateUser).not.toHaveBeenCalled()
    })
})

describe('DataService lists while they reload (#256)', () => {
    /** Every read answers once with something to show; later reads wait on `later` (or fail with it). */
    const setup = () => {
        const later = new Subject<never>()
        const calls: Record<string, number> = {}
        const first: Record<string, unknown> = {
            getUserGames: [{ id: 1 }],
            getGroupOverviews: [{ id: 7, name: 'Fridays', members: [] }],
            getUserReviews: [{ gameId: 1, review: 8 }],
            getUserMeets: [{ id: 3 }],
            getUserGamesHistory: { entries: [{ meetData: { id: 4 } }], hasMore: false },
            getUserHistorySummary: { nights: 1, gamesPlayed: 1, uniqueGames: 1, people: 1, mostPlayed: null, myMostPlayed: [] },
            getUserWishlist: [{ id: 2 }],
            getUserCollectionActivity: [{ id: 5 }],
            getUserProposals: [{ id: 6 }],
            getUserStats: { totalGamesValue: 40 },
            createGroup: {},
            acceptInvitation: {},
        }
        const fake = new Proxy(
            {},
            {
                get: (_target, name) => () => {
                    const key = name as string
                    calls[key] = (calls[key] ?? 0) + 1
                    if (key === 'createGroup' || key === 'acceptInvitation') return of({})
                    return calls[key] === 1 ? of(first[key] ?? []) : later
                },
            },
        )
        TestBed.configureTestingModule({
            providers: [
                { provide: Api, useValue: fake },
                { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
            ],
        })
        const service = TestBed.inject(DataService)
        showEverything(service)
        service.currentUser.set({ id: 1 } as never)
        TestBed.tick()
        return { service, later }
    }

    const lists = (service: DataService) => ({
        games: [service.userGames(), service.userGamesState().status],
        groups: [service.userGroups(), service.userGroupsState().status],
        reviews: [service.userReviews(), service.userReviewsState().status],
        meets: [service.userMeets(), service.userMeetsState().status],
        history: [service.userHistory(), service.userHistoryState().status],
        summary: [service.userHistorySummary(), service.userHistorySummaryState().status],
        wishlist: [service.userWishlist(), service.userWishlistState().status],
        activity: [service.userCollectionActivity(), service.userCollectionActivityState().status],
        proposals: [service.userProposals(), service.userProposalsState().status],
        stats: [service.userStats(), service.userStatsState().status],
    })
    const refreshAll = (service: DataService) => {
        service.refreshUserGames()
        service.refreshUserGroups()
        service.refreshGameReviews()
        service.refreshUserMeets()
        service.refreshUserHistory()
        service.refreshUserWishlist()
        service.refreshUserCollectionActivity()
        service.refreshUserProposals()
        service.refreshUserStats()
    }

    it('is loading, not empty, before the first answer', () => {
        TestBed.configureTestingModule({
            providers: [
                { provide: Api, useValue: new Proxy({}, { get: () => () => new Subject() }) },
                { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
            ],
        })
        const service = TestBed.inject(DataService)
        showEverything(service)
        service.currentUser.set({ id: 1 } as never)
        TestBed.tick()

        expect(service.userGamesState()).toEqual({ status: 'loading', value: undefined })
        expect(service.userHistoryState().status).toBe('loading')
        expect(service.userReviewsState().status).toBe('loading')
    })

    it('never empties a list on refresh: it keeps what it shows and says it is refreshing', () => {
        const { service } = setup()
        const before = lists(service)
        for (const [, status] of Object.values(before)) expect(status).toBe('ready')

        refreshAll(service)

        const during = lists(service)
        for (const [name, [value, status]] of Object.entries(during)) {
            expect([name, value]).toEqual([name, before[name as keyof typeof before][0]])
            expect([name, status]).toEqual([name, 'refreshing'])
        }
    })

    it('keeps the groups listed while they reload after creating a group or joining one', async () => {
        const { service } = setup()
        const groups = service.userGroups()

        await firstValueFrom(service.createGroup('Sundays'))
        expect(service.userGroups()).toBe(groups)
        expect(service.userGroupsState().status).toBe('refreshing')

        await firstValueFrom(service.acceptInvitation(9))
        expect(service.userGroups()).toBe(groups)
    })

    it('keeps what it showed when the refresh fails, and says it failed', () => {
        const { service, later } = setup()
        const before = lists(service)

        refreshAll(service)
        later.error(new Error('offline'))

        for (const [name, [value, status]] of Object.entries(lists(service))) {
            expect([name, value]).toEqual([name, before[name as keyof typeof before][0]])
            expect([name, status]).toEqual([name, 'error'])
        }
    })

    it('starts from loading again for the next person who signs in', () => {
        const { service } = setup()

        service.currentUser.set(null)
        TestBed.tick()

        expect(service.userGames()).toEqual([])
        expect(service.userGamesState().status).toBe('loading')
    })

    it('shows nothing of the last person to the next one, even while it loads', () => {
        const { service } = setup()
        expect(service.userGames()).toEqual([{ id: 1 }])

        service.currentUser.set({ id: 2 } as never)
        TestBed.tick()

        expect(service.userGames()).toEqual([])
        expect(service.userGamesState().status).toBe('loading')
    })

    it('keeps the lists, refreshing, when the same person is read again', () => {
        const { service } = setup()
        const games = service.userGames()

        service.currentUser.set({ id: 1, username: 'renamed' } as never)
        TestBed.tick()

        expect(service.userGames()).toBe(games)
        expect(service.userGamesState().status).toBe('refreshing')
    })

    it('takes no stopped load for a failure when the person changes', () => {
        const { service } = setup()
        const toast = TestBed.inject(ToastService) as unknown as { error: ReturnType<typeof vi.fn> }
        service.refreshUserGames()

        service.currentUser.set(null)
        TestBed.tick()
        expect(toast.error).not.toHaveBeenCalled()
        expect(service.userGamesState().status).toBe('loading')
    })
})

describe('DataService group shelves (#262)', () => {
    const user = { id: 1, username: 'ana', displayName: 'Ana', avatar: null } as unknown as UserType
    const overview = (id: number) => ({
        id,
        name: `Group ${id}`,
        createdBy: 1,
        createdAt: '2026-09-01',
        gameCount: 1,
        members: [],
        placeholders: [],
    })
    const shelf = { games: [], owners: [], reviews: [] }

    const setup = (overrides: Record<string, (...args: Array<unknown>) => unknown> = {}) => {
        const calls: Record<string, number> = {}
        const answers: Record<string, (...args: Array<unknown>) => unknown> = {
            getGroupOverviews: () => of([overview(7), overview(8)]),
            getGroupShelf: () => of(shelf),
            saveGameReview: () => of({}),
            ...overrides,
        }
        const api = new Proxy(
            {},
            {
                get:
                    (_target, name: string) =>
                    (...args: Array<unknown>) => {
                        calls[name] = (calls[name] ?? 0) + 1
                        return (answers[name] ?? (() => of([])))(...args)
                    },
            },
        )
        TestBed.configureTestingModule({
            providers: [
                { provide: Api, useValue: api },
                { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
            ],
        })
        const service = TestBed.inject(DataService)
        showEverything(service)
        service.currentUser.set(user)
        TestBed.tick()
        const settle = () => new Promise((resolve) => setTimeout(resolve))
        /** A page showing every group's games, open until `close`. */
        const openPage = () => {
            const destroyed: Array<() => void> = []
            service.loadUserGroupsWithShelves({ onDestroy: (callback: () => void) => destroyed.push(callback) } as never)
            return {
                close: () => {
                    for (const callback of destroyed) callback()
                },
            }
        }
        return { service, calls, settle, openPage }
    }

    it('reads a shelf once, and again after your groups load again', async () => {
        const { service, calls } = setup()

        await service.groupShelf(7)
        await service.groupShelf(7)
        expect(calls['getGroupShelf']).toBe(1)

        const revision = service.groupShelvesRevision()
        service.refreshUserGroups()
        await service.groupShelf(7)
        expect(calls['getGroupShelf']).toBe(2)
        expect(service.groupShelvesRevision()).toBe(revision + 1)
    })

    it('reads the shelves again after you rate a game, since they hold the ratings', async () => {
        const { service, calls } = setup()
        await service.groupShelf(7)
        const revision = service.groupShelvesRevision()

        service.saveGameReview(1, 42, 8)
        await service.groupShelf(7)

        expect(calls['getGroupShelf']).toBe(2)
        expect(service.groupShelvesRevision()).toBe(revision + 1)
    })

    it('follows your groups only while a page showing every group’s games is open', async () => {
        const { service, calls, settle, openPage } = setup()

        const page = openPage()
        await settle()
        expect(calls['getGroupShelf']).toBe(2)
        expect(service.userGroupsWithShelves().map((group) => group.id)).toEqual([7, 8])

        service.refreshUserGroups()
        await settle()
        expect(calls['getGroupShelf']).toBe(4)

        page.close()
        service.refreshUserGroups()
        await settle()
        expect(calls['getGroupShelf']).toBe(4)

        // Opened again: read afresh, since the groups changed meanwhile; not when nothing did.
        const again = openPage()
        await settle()
        expect(calls['getGroupShelf']).toBe(6)
        again.close()
        openPage()
        await settle()
        expect(calls['getGroupShelf']).toBe(6)
    })

    it('reloads the game counts after a collection change without reading the invitations again', async () => {
        const { service, calls, settle } = setup()
        await settle()
        expect(calls['getGroupInvitations']).toBe(2)

        service.refreshUserGames()
        await settle()

        expect(calls['getGroupOverviews']).toBe(2)
        expect(calls['getGroupInvitations']).toBe(2)
    })

    it('still reads the invitations when a collection change replaces the first load of your groups', async () => {
        const first = new Subject<Array<ReturnType<typeof overview>>>()
        let overviewCalls = 0
        const { service, calls, settle } = setup({
            getGroupOverviews: () => (++overviewCalls === 1 ? first : of([overview(7), overview(8)])),
        })

        service.refreshUserGames()
        first.next([overview(7)])
        await settle()

        expect(calls['getGroupInvitations']).toBe(2)
    })

    describe('a group you leave or delete (#316)', () => {
        for (const [what, remove] of [
            ['leave', (service: DataService, groupId: number) => firstValueFrom(service.leaveGroup(groupId))],
            ['delete', (service: DataService, groupId: number) => firstValueFrom(service.deleteGroup(groupId))],
        ] as const) {
            it(`forgets the shelf of a group you ${what}, and takes it off every group’s games, reading nothing again`, async () => {
                const { service, calls, settle, openPage } = setup({ leaveGroup: () => of({}), deleteGroup: () => of({}) })
                openPage()
                await settle()
                expect(service.userGroupsWithShelves().map((group) => group.id)).toEqual([7, 8])
                const revision = service.groupShelvesRevision()

                await remove(service, 7)

                expect(service.userGroups().map((group) => group.id)).toEqual([8])
                expect(service.userGroupsWithShelves().map((group) => group.id)).toEqual([8])
                expect(calls['getGroupOverviews']).toBe(1)
                expect(calls['getGroupShelf']).toBe(2)
                // The other groups did not change: their pages keep what they show.
                expect(service.groupShelvesRevision()).toBe(revision)
                await service.groupShelf(8)
                expect(calls['getGroupShelf']).toBe(2)
                // That group's shelf is no longer kept.
                await service.groupShelf(7)
                expect(calls['getGroupShelf']).toBe(3)
            })
        }

        it('keeps a group you left out of every group’s games, even when its shelf answers afterwards', async () => {
            const held = new Subject<typeof shelf>()
            const { service, settle, openPage } = setup({
                getGroupShelf: (...args: Array<unknown>) => (args[1] === 7 ? held : of(shelf)),
                leaveGroup: () => of({}),
            })
            openPage()
            await settle()

            await firstValueFrom(service.leaveGroup(7))
            held.next(shelf)
            await settle()

            expect(service.userGroupsWithShelvesState().status).toBe('ready')
            expect(service.userGroupsWithShelves().map((group) => group.id)).toEqual([8])
        })

        it('keeps the group, and its shelf, when leaving fails', async () => {
            const { service, calls } = setup({ leaveGroup: () => throwError(() => new HttpErrorResponse({ status: 500 })) })
            await service.groupShelf(7)

            await expect(firstValueFrom(service.leaveGroup(7))).rejects.toBeInstanceOf(HttpErrorResponse)

            expect(service.userGroups().map((group) => group.id)).toEqual([7, 8])
            await service.groupShelf(7)
            expect(calls['getGroupShelf']).toBe(1)
        })
    })

    describe('joining a group as a new person (#316)', () => {
        it('reads your groups again, for that group’s people and counts, without the invitations', async () => {
            let joined = false
            const { service, calls, settle } = setup({
                joinGroupAsNewPerson: () => {
                    joined = true
                    return of({ id: 22 })
                },
                getGroupOverviews: () => of([{ ...overview(7), placeholders: joined ? [{ id: 22 }] : [] }, overview(8)]),
            })
            await settle()
            await service.groupShelf(7)
            expect(service.userGroups()[0]?.placeholders).toEqual([])
            const revision = service.groupShelvesRevision()

            await service.joinGroupAsNewPerson(7)
            await settle()

            expect(calls['joinGroupAsNewPerson']).toBe(1)
            expect(calls['getGroupOverviews']).toBe(2)
            expect(calls['getGroupInvitations']).toBe(2)
            expect(service.userGroups()[0]?.placeholders).toEqual([{ id: 22 }])
            // Its shelf is read again too, with the new person.
            expect(service.groupShelvesRevision()).toBe(revision + 1)
            await service.groupShelf(7)
            expect(calls['getGroupShelf']).toBe(2)
        })

        it('reads nothing again when joining fails, and lets the page explain', async () => {
            const { service, calls, settle } = setup({
                joinGroupAsNewPerson: () => throwError(() => new HttpErrorResponse({ status: 409 })),
            })
            await settle()

            await expect(service.joinGroupAsNewPerson(7)).rejects.toBeInstanceOf(HttpErrorResponse)
            await settle()

            expect(calls['getGroupOverviews']).toBe(1)
        })
    })
})

describe('DataService lists loaded when shown (#263)', () => {
    let now = 1_000_000

    beforeEach(() => {
        now = 1_000_000
        vi.spyOn(Date, 'now').mockImplementation(() => now)
    })

    afterEach(() => vi.restoreAllMocks())

    /** Every read answers empty unless `answers` names it; `calls` counts the reads by name. */
    const setup = (answers: Record<string, (...args: Array<unknown>) => unknown> = {}) => {
        const calls: Record<string, number> = {}
        const toast = { success: vi.fn(), error: vi.fn() }
        const api = new Proxy(
            {},
            {
                get:
                    (_target, name) =>
                    (...args: Array<unknown>) => {
                        const key = name as string
                        calls[key] = (calls[key] ?? 0) + 1
                        const answer = answers[key]
                        return answer ? answer(...args) : of([])
                    },
            },
        )
        TestBed.configureTestingModule({
            providers: [
                { provide: Api, useValue: api },
                { provide: ToastService, useValue: toast },
            ],
        })
        const service = TestBed.inject(DataService)
        const signIn = (user: Partial<UserType> = { id: 1, username: 'organizer' }) => {
            service.currentUser.set(user as UserType)
            TestBed.tick()
        }
        const open = (keys: ReadonlyArray<UserDataKey>) => {
            const page = fakePage()
            service.use(keys, page.ref)
            return page
        }
        const reads = () => Object.fromEntries(Object.entries(calls).filter(([name]) => name.startsWith('get')))
        return { service, calls, toast, signIn, open, reads }
    }

    it('reads nothing at sign-in that no open page shows', () => {
        const { signIn, reads } = setup()

        signIn()

        expect(reads()).toEqual({})
    })

    it('reads only what the open pages show: on a settings page, the inbox in the header', () => {
        const { signIn, open, reads } = setup()
        open(['notifications', 'invitations'])

        signIn()

        expect(reads()).toEqual({ getUserNotifications: 1, getUserInvitations: 1 })
    })

    it('shows a list opened again at once, asks nothing while it is fresh, and reads it again quietly after', () => {
        let answer: Observable<unknown> = of([{ id: 1 }])
        const { service, signIn, open, calls } = setup({ getUserGames: () => answer })
        signIn()
        open(['games']).destroy()
        expect(calls['getUserGames']).toBe(1)

        now += FRESH_FOR_MS - 1
        open(['games']).destroy()
        expect(calls['getUserGames']).toBe(1)

        now += 1
        const later = new Subject<Array<{ id: number }>>()
        answer = later
        open(['games'])
        expect(calls['getUserGames']).toBe(2)
        // Shown as it is while the newer copy is on its way: no skeleton, no "refreshing".
        expect(service.userGamesState()).toEqual({ status: 'ready', value: [{ id: 1 }] })

        later.next([{ id: 1 }, { id: 2 }])
        later.complete()
        expect(service.userGamesState()).toEqual({ status: 'ready', value: [{ id: 1 }, { id: 2 }] })
    })

    it('changes nothing when the quiet read brings what is shown', () => {
        const { service, signIn, open } = setup({ getUserGames: () => of([{ id: 1 }]) })
        signIn()
        open(['games']).destroy()
        const shown = service.userGames()

        now += FRESH_FOR_MS
        open(['games'])

        expect(service.userGames()).toBe(shown)
    })

    it('keeps what is shown, without a toast, when the quiet read fails', () => {
        let answer: () => Observable<unknown> = () => of([{ id: 1 }])
        const { service, toast, signIn, open, calls } = setup({ getUserGames: () => answer() })
        signIn()
        open(['games']).destroy()

        now += FRESH_FOR_MS
        answer = () => throwError(() => new HttpErrorResponse({ status: 500 }))
        open(['games'])

        expect(calls['getUserGames']).toBe(2)
        expect(service.userGamesState()).toEqual({ status: 'ready', value: [{ id: 1 }] })
        expect(toast.error).not.toHaveBeenCalled()
    })

    it('shares a read on its way between pages that open together', () => {
        const { signIn, open, calls } = setup({ getUserGames: () => new Subject() })
        signIn()

        open(['games'])
        open(['games'])

        expect(calls['getUserGames']).toBe(1)
    })

    it('reloads after a write a list a page shows, and leaves the rest to the next page that shows them', () => {
        const { service, signIn, open, calls } = setup({ getUserGames: () => of([{ id: 1 }]), getUserWishlist: () => of([{ id: 2 }]) })
        signIn()
        open(['games'])
        open(['wishlist']).destroy()

        service.refreshUserGames()
        service.refreshUserWishlist()

        expect(calls['getUserGames']).toBe(2)
        // Nobody shows the activity, your groups or the wishlist now.
        expect([calls['getUserCollectionActivity'], calls['getGroupOverviews'], calls['getUserWishlist']]).toEqual([
            undefined,
            undefined,
            1,
        ])

        // Fresh by age, but changed since: the next page that shows it reads it again.
        open(['wishlist'])
        expect(calls['getUserWishlist']).toBe(2)
    })

    it('drops an answer on its way for a list nobody shows once a write changes it', () => {
        const pending = new Subject<Array<{ id: number }>>()
        let answer: Observable<unknown> = pending
        const { service, signIn, open } = setup({ getUserWishlist: () => answer })
        signIn()
        open(['wishlist']).destroy()

        service.refreshUserWishlist()
        pending.next([{ id: 2 }])
        expect(service.userWishlist()).toEqual([])

        answer = of([{ id: 3 }])
        open(['wishlist'])
        expect(service.userWishlist()).toEqual([{ id: 3 }])
    })

    it('refreshes game nights with the inbox only while a page shows them', () => {
        const { service, signIn, open, calls } = setup()
        signIn()

        service.refreshSharedActivity(true)
        expect([calls['getUserNotifications'], calls['getUserMeets']]).toEqual([1, undefined])

        open(['meets'])
        expect(calls['getUserMeets']).toBe(1)
        service.refreshSharedActivity(true)
        expect(calls['getUserMeets']).toBe(2)
    })

    it('reads the invitations of the groups you own only for a page that shows them, and once', async () => {
        const groups = [
            { id: 7, createdBy: 1, name: 'Mine', members: [] },
            { id: 8, createdBy: 2, name: 'Theirs', members: [] },
        ]
        const { service, signIn, open, calls } = setup({
            getGroupOverviews: () => of(groups),
            getGroupInvitations: () => of([{ id: 30 }]),
            createGroup: () => of({}),
        })
        signIn()

        open(['groups'])
        expect([calls['getGroupOverviews'], calls['getGroupInvitations']]).toEqual([1, undefined])

        open(['groupInvitations'])
        expect([calls['getGroupOverviews'], calls['getGroupInvitations']]).toEqual([1, 1])
        expect(service.invitationsGroupIndex()).toEqual({ 7: [{ id: 30 }], 8: [] })

        open(['groupInvitations'])
        expect(calls['getGroupInvitations']).toBe(1)

        // A group of yours more: your groups and their invitations are read again.
        await firstValueFrom(service.createGroup('Sundays'))
        expect([calls['getGroupOverviews'], calls['getGroupInvitations']]).toEqual([2, 2])
    })

    describe('withdrawing an invitation', () => {
        const waiting = [{ id: 30 }, { id: 31 }]
        const listed = (deleteInvitation: () => Observable<unknown>) => {
            // The person of invitation 30 joined since the page read the lists.
            const getGroupOverviews = vi
                .fn()
                .mockReturnValueOnce(of([{ id: 7, createdBy: 1, name: 'Mine', members: [{ id: 1 }] }]))
                .mockReturnValue(of([{ id: 7, createdBy: 1, name: 'Mine', members: [{ id: 1 }, { id: 2 }] }]))
            const getGroupInvitations = vi
                .fn()
                .mockReturnValueOnce(of(waiting))
                .mockReturnValue(of(waiting.slice(1)))
            const toasts = { success: vi.fn(), info: vi.fn(), error: vi.fn() }
            TestBed.overrideProvider(ToastService, { useValue: toasts })
            const result = setup({ getGroupOverviews, getGroupInvitations, deleteInvitation })
            result.signIn()
            result.open(['groups', 'groupInvitations'])
            expect(result.service.invitationsGroupIndex()).toEqual({ 7: waiting })
            return { ...result, toasts, getGroupOverviews, getGroupInvitations }
        }

        it('takes it off the list', async () => {
            const { service, toasts, getGroupOverviews } = listed(() => of({ success: true }))

            await firstValueFrom(service.removeInvitedFromGroup(30))

            expect(service.invitationsGroupIndex()).toEqual({ 7: [{ id: 31 }] })
            expect(toasts.success).toHaveBeenCalledWith('Invitation removed')
            expect(getGroupOverviews).toHaveBeenCalledTimes(1)
        })

        it('says one already answered is no longer waiting, and shows who joined', async () => {
            const { service, toasts, getGroupInvitations } = listed(() => throwError(() => new HttpErrorResponse({ status: 404 })))

            await firstValueFrom(service.removeInvitedFromGroup(30))

            expect(service.invitationsGroupIndex()).toEqual({ 7: [{ id: 31 }] })
            expect(toasts.info).toHaveBeenCalledExactlyOnceWith('This invitation was already answered or withdrawn.')
            expect(toasts.error).not.toHaveBeenCalled()
            expect(service.userGroups()[0]?.members).toHaveLength(2)
            expect(getGroupInvitations).toHaveBeenCalledTimes(2)
        })

        it('keeps it when it could not be withdrawn', async () => {
            const { service, toasts, getGroupOverviews } = listed(() => throwError(() => new HttpErrorResponse({ status: 500 })))

            await expect(firstValueFrom(service.removeInvitedFromGroup(30))).rejects.toThrow()

            expect(service.invitationsGroupIndex()).toEqual({ 7: waiting })
            expect(toasts.error).toHaveBeenCalledWith('Error removing invitation')
            expect(getGroupOverviews).toHaveBeenCalledTimes(1)
        })
    })

    it('reads the invitations with your groups when a page asks for both before they load', () => {
        const { signIn, open, calls } = setup({
            getGroupOverviews: () => of([{ id: 7, createdBy: 1, name: 'Mine', members: [] }]),
            getGroupInvitations: () => of([]),
        })
        open(['groupInvitations'])

        signIn()

        expect([calls['getGroupOverviews'], calls['getGroupInvitations']]).toEqual([1, 1])
    })

    it('reloads what is shown when the same person is read again, and the rest when next shown', () => {
        const { signIn, open, calls } = setup()
        signIn({ id: 1, username: 'organizer' })
        open(['games'])
        open(['wishlist']).destroy()

        signIn({ id: 1, username: 'organizer2' })

        expect([calls['getUserGames'], calls['getUserWishlist']]).toEqual([2, 1])
        open(['wishlist'])
        expect(calls['getUserWishlist']).toBe(2)
    })

    it('reads your groups for a page that shows every group’s games', async () => {
        const { service, signIn, calls } = setup({
            getGroupOverviews: () => of([{ id: 7, createdBy: 2, name: 'Fridays', members: [], placeholders: [] }]),
            getGroupShelf: () => of({ games: [], owners: [], reviews: [] }),
        })
        signIn()

        service.loadUserGroupsWithShelves(fakePage().ref)

        expect(calls['getGroupOverviews']).toBe(1)
        await vi.waitFor(() => expect(service.userGroupsWithShelvesState().status).toBe('ready'))
        expect(calls['getGroupShelf']).toBe(1)
    })

    it('reloads, refreshing, a list changed while no page showed it, so the old copy never passes for current', () => {
        let answer: Observable<unknown> = of([{ id: 6 }])
        const { service, signIn, open } = setup({ getUserProposals: () => answer })
        signIn()
        open(['proposals']).destroy()

        // A proposal sent from the avatar menu while My submissions is closed (#326).
        service.refreshUserProposals()
        const later = new Subject<Array<{ id: number }>>()
        answer = later
        open(['proposals'])

        expect(service.userProposalsState()).toEqual({ status: 'refreshing', value: [{ id: 6 }] })
        later.next([{ id: 6 }, { id: 7 }])
        later.complete()
        expect(service.userProposalsState()).toEqual({ status: 'ready', value: [{ id: 6 }, { id: 7 }] })
    })

    it('keeps a group you left while a quiet read of your groups was on its way', async () => {
        const groups = [
            { id: 7, createdBy: 2, name: 'Fridays', members: [], placeholders: [] },
            { id: 8, createdBy: 2, name: 'Sundays', members: [], placeholders: [] },
        ]
        let answer: Observable<unknown> = of(groups)
        const { service, signIn, open } = setup({ getGroupOverviews: () => answer, leaveGroup: () => of({}) })
        signIn()
        open(['groups']).destroy()

        now += FRESH_FOR_MS
        const older = new Subject<typeof groups>()
        answer = older
        open(['groups'])
        await firstValueFrom(service.leaveGroup(8))
        older.next(groups)

        expect(service.userGroups().map((group) => group.id)).toEqual([7])
    })

    describe('the game nights of a group you leave or delete', () => {
        const night = (id: number, groupId: number) => ({ id, groupId, status: 'active', meetDate: '2026-12-03T19:00:00.000Z' })

        for (const what of ['leave', 'delete'] as const) {
            it(`takes them off Home at once when you ${what} it, then reads your nights again`, async () => {
                const { service, signIn, open, calls } = setup({
                    getUserMeets: () => of(calls['getUserMeets'] === 1 ? [night(1, 7), night(2, 8)] : [night(2, 8)]),
                    leaveGroup: () => of({}),
                    deleteGroup: () => of({}),
                })
                signIn()
                open(['meets'])
                expect(service.userMeets().map((meet) => meet.id)).toEqual([1, 2])

                await firstValueFrom(what === 'leave' ? service.leaveGroup(7) : service.deleteGroup(7))

                expect(service.userMeets().map((meet) => meet.id)).toEqual([2])
                expect(calls['getUserMeets']).toBe(2)
            })
        }

        it('takes them off at once while no page shows them, and reads them when one does', async () => {
            const held = new Subject<Array<ReturnType<typeof night>>>()
            const { service, signIn, open, calls } = setup({
                getUserMeets: () => (calls['getUserMeets'] === 1 ? of([night(1, 7), night(2, 8)]) : held),
                leaveGroup: () => of({}),
            })
            signIn()
            open(['meets']).destroy()

            await firstValueFrom(service.leaveGroup(7))

            // Left from the group's own page: Home is not open, so nothing is read yet.
            expect(service.userMeets().map((meet) => meet.id)).toEqual([2])
            expect(calls['getUserMeets']).toBe(1)

            open(['meets'])
            expect(calls['getUserMeets']).toBe(2)
            // While they load again, the group you left stays off.
            expect(service.userMeets().map((meet) => meet.id)).toEqual([2])
            held.next([night(2, 8)])
            held.complete()
            expect(service.userMeetsState().status).toBe('ready')
        })

        it('keeps them when leaving fails', async () => {
            const { service, signIn, open, calls } = setup({
                getUserMeets: () => of([night(1, 7), night(2, 8)]),
                leaveGroup: () => throwError(() => new HttpErrorResponse({ status: 500 })),
            })
            signIn()
            open(['meets'])

            await expect(firstValueFrom(service.leaveGroup(7))).rejects.toBeInstanceOf(HttpErrorResponse)

            expect(service.userMeets().map((meet) => meet.id)).toEqual([1, 2])
            expect(calls['getUserMeets']).toBe(1)
        })
    })

    it('drops a quiet read still on its way at sign-out', () => {
        let answer: Observable<unknown> = of([{ id: 1 }])
        const { service, signIn, open } = setup({ getUserGames: () => answer })
        signIn()
        open(['games']).destroy()

        now += FRESH_FOR_MS
        const late = new Subject<Array<{ id: number }>>()
        answer = late
        open(['games'])
        service.currentUser.set(null)
        TestBed.tick()
        late.next([{ id: 1 }, { id: 2 }])

        expect(service.userGames()).toEqual([])
        expect(service.userGamesState().status).toBe('loading')
    })
})
