import { Logger } from '@nestjs/common'

import { fakeDatabase } from '../../../../test/fake-database.js'

import { ActivityNotifier, formatSessionDate } from './activity-notifier.service.js'

const rows = (values: Array<Array<unknown>>) => ({ rows: values })

function setup(invited: Array<[number, string]> = [], createNotifications = vi.fn().mockResolvedValue({ rowsAffected: 1 })) {
    const database = {
        createNotifications,
        createOrCancel: vi.fn().mockResolvedValue(undefined),
        recordShelfChange: vi.fn().mockResolvedValue(undefined),
        getSessionNotificationContext: vi.fn().mockResolvedValue(rows([[7, 'Thursdays', '2026-10-09T17:00:00.000Z', 'Europe/Madrid']])),
        getSessionInvitedAccounts: vi.fn().mockResolvedValue(rows(invited)),
        getGroupNotificationContext: vi.fn().mockResolvedValue(
            rows([
                ['Thursdays', 1],
                ['Thursdays', 2],
                ['Thursdays', 3],
            ]),
        ),
        getAccountName: vi.fn(async (accountId: number) => rows([[{ 9: 'Olga' }[accountId] ?? 'Ana']])),
        getGroupPersonById: vi.fn().mockResolvedValue(rows([])),
        getGameTitles: vi.fn().mockResolvedValue(rows([[40, 'Catan']])),
    }

    return { database, notifier: new ActivityNotifier(fakeDatabase(database)) }
}

const sentTo = (createNotifications: ReturnType<typeof vi.fn>) =>
    (createNotifications.mock.calls[0]?.[0] as Array<{ accountId: number }>).map(notification => notification.accountId)

describe('ActivityNotifier', () => {
    it('tells everyone invited, except the organizer, that a night was planned', async () => {
        const { database, notifier } = setup([
            [1, 'accepted'],
            [2, 'pending'],
            [3, 'pending'],
        ])

        await notifier.sessionPlanned(21, 1)

        expect(sentTo(database.createNotifications)).toEqual([2, 3])
        expect(database.createNotifications.mock.calls[0]?.[0][0]).toEqual({
            accountId: 2,
            type: 'meeting_scheduled',
            message: 'Ana planned a game night in Thursdays for Fri 9 Oct, 19:00. Can you make it?',
            data: { account: 1, meeting: 21, group: 7 },
        })
    })

    it('skips people who declined when a night starts, but tells them when it is cancelled', async () => {
        const invited: Array<[number, string]> = [
            [1, 'accepted'],
            [2, 'declined'],
            [3, 'accepted'],
        ]
        const started = setup(invited)

        await started.notifier.sessionChanged(21, 1, 'active')
        expect(sentTo(started.database.createNotifications)).toEqual([3])
        expect(started.database.createNotifications.mock.calls[0]?.[0][0].type).toBe('session_started')

        const cancelled = setup(invited)

        await cancelled.notifier.sessionChanged(21, 1, 'cancelled')
        expect(sentTo(cancelled.database.createNotifications)).toEqual([2, 3])
        expect(cancelled.database.createNotifications.mock.calls[0]?.[0][0].message).toBe(
            'Ana cancelled the Thursdays game night of Fri 9 Oct, 19:00.',
        )
    })

    it('tells the other members when someone joins, unless they had not read yet that the person left', async () => {
        const { database, notifier } = setup()

        await notifier.memberJoined(7, 3)

        expect(sentTo(database.createOrCancel)).toEqual([1, 2])
        expect(database.createOrCancel.mock.calls[0]?.[0][0]).toEqual({
            accountId: 1,
            type: 'user_joined_group',
            message: 'Ana joined Thursdays.',
            data: { account: 3, group: 7 },
        })
        expect(database.createOrCancel.mock.calls[0]?.[1]).toEqual({ type: 'user_left_group', data: { group: 7, member: 3 } })
    })

    it('tells the members still in the group when someone leaves, unless they had not read yet that the person joined', async () => {
        const { database, notifier } = setup()

        // Ana (3) has already left: she is not among the members any more.
        database.getGroupNotificationContext.mockResolvedValue(
            rows([
                ['Thursdays', 1],
                ['Thursdays', 2],
            ]),
        )
        await notifier.memberLeft(7, 3, 3)

        expect(sentTo(database.createOrCancel)).toEqual([1, 2])
        expect(database.createOrCancel.mock.calls[0]?.[0][0]).toEqual({
            accountId: 1,
            type: 'user_left_group',
            message: 'Ana left Thursdays.',
            data: { account: 3, group: 7, member: 3 },
        })
        expect(database.createOrCancel.mock.calls[0]?.[1]).toEqual({ type: 'user_joined_group', data: { group: 7, account: 3 } })
    })

    it('says who removed whom, and does not tell the owner who did it', async () => {
        const { database, notifier } = setup()

        database.getGroupNotificationContext.mockResolvedValue(
            rows([
                ['Thursdays', 9],
                ['Thursdays', 2],
            ]),
        )
        await notifier.memberLeft(7, 3, 9)

        expect(sentTo(database.createOrCancel)).toEqual([2])
        expect(database.createOrCancel.mock.calls[0]?.[0][0]).toMatchObject({
            message: 'Olga removed Ana from Thursdays.',
            data: { account: 9, group: 7, member: 3 },
        })
    })

    it('tells who entered a group person game what changed, and speaks of a member changing their own as themselves', async () => {
        const changes = ['owned', 'not_owned', 'unsure', 'preference', 'preference_removed'] as const
        const messages = async (personAccountId: number | null) => {
            const { database, notifier } = setup()

            // id, groupId, accountId, … displayName at 5, as PERSON_COLUMNS selects them.
            database.getGroupPersonById.mockResolvedValue(rows([[8, 7, personAccountId, 'active', 'linked', 'Leo']]))
            for (const change of changes) {
                await notifier.groupPersonEntryChanged({
                    groupId: 7,
                    actorAccountId: 3,
                    enteredByAccountId: 2,
                    groupPersonId: 8,
                    gameId: 40,
                    change,
                })
            }
            return database.createNotifications.mock.calls.map(call => (call[0] as Array<{ message: string }>)[0]?.message)
        }

        expect(await messages(null)).toEqual([
            "Ana added Catan to Leo's games, in Thursdays.",
            "Ana removed Catan from Leo's games in Thursdays.",
            'Ana marked Catan as unsure for Leo, in Thursdays.',
            'Ana changed how much Leo likes Catan, in Thursdays.',
            'Ana removed what Leo thinks of Catan, in Thursdays.',
        ])
        expect(await messages(3)).toEqual([
            'Ana added Catan to their games, in Thursdays.',
            'Ana removed Catan from their games in Thursdays.',
            "Ana isn't sure they have Catan, in Thursdays.",
            'Ana changed how much they like Catan, in Thursdays.',
            'Ana removed what they think of Catan, in Thursdays.',
        ])
    })

    it('tells a member when someone else changes their own games, once, as "you" (#390)', async () => {
        const { database, notifier } = setup()

        // Leo is member 1; member 2 had entered the value before.
        database.getGroupPersonById.mockResolvedValue(rows([[8, 7, 1, 'active', 'linked', 'Leo']]))
        await notifier.groupPersonEntryChanged({
            groupId: 7,
            actorAccountId: 3,
            enteredByAccountId: 2,
            groupPersonId: 8,
            gameId: 40,
            change: 'owned',
        })
        await notifier.groupPersonEntryChanged({
            groupId: 7,
            actorAccountId: 3,
            enteredByAccountId: null,
            groupPersonId: 8,
            gameId: 40,
            change: 'preference',
        })
        // Leo had entered it himself: he hears it once, as "you".
        await notifier.groupPersonEntryChanged({
            groupId: 7,
            actorAccountId: 3,
            enteredByAccountId: 1,
            groupPersonId: 8,
            gameId: 40,
            change: 'not_owned',
        })

        const sent = database.createNotifications.mock.calls.map(
            call => (call[0] as Array<{ accountId: number; message: string; data: object }>)[0],
        )

        expect(sent.map(notification => [notification?.accountId, notification?.message])).toEqual([
            [1, 'Ana says you have Catan, in Thursdays.'],
            [2, "Ana added Catan to Leo's games, in Thursdays."],
            [1, 'Ana changed how much you like Catan, in Thursdays.'],
            [1, "Ana says you don't have Catan, in Thursdays."],
        ])
        expect(sent[0]?.data).toEqual({ account: 3, group: 7, person: 8, game: 40, change: 'owned', you: 1 })
    })

    it('records a shelf change under the name of the person whose shelf it is', async () => {
        const { database, notifier } = setup()

        await notifier.shelfChanged(3, { added: [40] })

        expect(database.recordShelfChange).toHaveBeenCalledWith(3, 'Ana', { added: [40], removed: [] })
    })

    it('records nothing for a change that changed nothing, and never fails the change itself', async () => {
        const { database, notifier } = setup()

        await notifier.shelfChanged(3, { added: [], removed: [] })
        expect(database.recordShelfChange).not.toHaveBeenCalled()

        database.recordShelfChange.mockRejectedValue(new Error('database down'))
        await expect(notifier.shelfChanged(3, { removed: [40] })).resolves.toBeUndefined()
    })

    it('sends nothing when nobody else is concerned', async () => {
        const { database, notifier } = setup([[1, 'accepted']])

        await notifier.sessionPlanned(21, 1)

        expect(database.createNotifications).not.toHaveBeenCalled()
    })

    it('never fails the request that caused it, and logs which notification failed', async () => {
        const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
        const { notifier } = setup([[2, 'pending']], vi.fn().mockRejectedValue(new Error('database down')))

        await expect(notifier.sessionPlanned(21, 1)).resolves.toBeUndefined()
        expect(warn).toHaveBeenCalledWith('{"event":"notification_failed","notification":"session_planned","error":"Error"}')
        warn.mockRestore()
    })

    describe('on Vercel (#253)', () => {
        const VERCEL_REQUEST_CONTEXT = Symbol.for('@vercel/request-context')
        const contexts = globalThis as Record<symbol, unknown>
        let kept: Array<Promise<unknown>>

        beforeEach(() => {
            kept = []
            contexts[VERCEL_REQUEST_CONTEXT] = { get: () => ({ waitUntil: (promise: Promise<unknown>) => kept.push(promise) }) }
        })

        afterEach(() => {
            delete contexts[VERCEL_REQUEST_CONTEXT]
        })

        it('answers before the notification is written, and still writes it after the response', async () => {
            let write!: () => void
            const written = new Promise<void>(resolve => (write = resolve))
            const createNotifications = vi.fn(async () => {
                await written
                return { rowsAffected: 1 }
            })
            const { database, notifier } = setup(
                [
                    [1, 'accepted'],
                    [2, 'pending'],
                ],
                createNotifications,
            )

            await notifier.sessionPlanned(21, 1)

            expect(kept).toHaveLength(1)
            await vi.waitFor(() => expect(createNotifications).toHaveBeenCalledOnce())
            write()
            await Promise.all(kept)
            expect(sentTo(database.createNotifications)).toEqual([2])
        })

        it('logs a notification that fails after the response, and the kept work never rejects', async () => {
            const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
            const { notifier } = setup([[2, 'pending']], vi.fn().mockRejectedValue(new Error('database down')))

            await expect(notifier.sessionPlanned(21, 1)).resolves.toBeUndefined()
            await expect(Promise.all(kept)).resolves.toEqual([undefined])
            expect(warn).toHaveBeenCalledWith('{"event":"notification_failed","notification":"session_planned","error":"Error"}')
            warn.mockRestore()
        })
    })

    it('formats the date in the session timezone, and in UTC for an unknown one', () => {
        expect(formatSessionDate('2026-10-09T17:00:00.000Z', 'Europe/Madrid')).toBe('Fri 9 Oct, 19:00')
        expect(formatSessionDate('2026-10-09T17:00:00.000Z', 'Mars/Olympus')).toBe('Fri 9 Oct, 17:00')
    })
})
