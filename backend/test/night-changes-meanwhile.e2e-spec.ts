import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

import { INestApplication } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import request from 'supertest'

import { AppModule } from './../src/app.module.js'
import { ClerkTokenVerifier } from './../src/modules/common/auth/clerk-token-verifier.js'
import { FakeClerkTokenVerifier, sessionFor } from './fake-clerk-token-verifier.js'
import { removeTestDatabase } from './remove-test-database.js'

const repositoryRoot = resolve(__dirname, '../..')
const testDatabasePath = resolve(__dirname, 'night-changes-meanwhile.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

// Who came, the shortlist and the results, changed by two people from pages read at different moments (#459).
describe('changing a night someone else is changing too (e2e)', () => {
    let app: INestApplication

    beforeAll(async () => {
        rmSync(testDatabasePath, { force: true })
        const schema = readFileSync(resolve(repositoryRoot, 'database/schema/schema.sql'), 'utf8')

        execFileSync('sqlite3', [testDatabasePath], { input: schema, encoding: 'utf8' })
        execFileSync(process.execPath, [resolve(repositoryRoot, 'database/scripts/migrate.mjs')], {
            cwd: repositoryRoot,
            env: { ...process.env, TURSO_DATABASE_URL: `file:${testDatabasePath}`, TURSO_AUTH_TOKEN: '', MIGRATION_BASELINE: '0005' },
            encoding: 'utf8',
        })
        // Olga owns Fridays. Night 60 has group people only, night 61 accounts and a group person, night 62 accounts only, night 63 as 61.
        execFileSync('sqlite3', [testDatabasePath], {
            input: `
                INSERT INTO Account (id, email, username, avatar, displayName, clerkUserId, isAdmin, isDeleted) VALUES
                    (1, 'olga@example.test', 'olgaplays', ${avatar}, 'Olga', 'user_olga', 0, 0),
                    (2, 'pau@example.test', 'pauplays', ${avatar}, 'Paula', 'user_pau', 0, 0),
                    (3, 'quim@example.test', 'quimplays', ${avatar}, 'Quim', 'user_quim', 0, 0);
                INSERT INTO UserGroup (id, name, createdBy) VALUES (10, 'Fridays', 1);
                INSERT INTO GroupMembership (accountId, groupId) VALUES (1, 10), (2, 10), (3, 10);
                INSERT INTO GroupPerson (id, groupId, accountId, kind, displayName, createdByAccountId) VALUES
                    (21, 10, 1, 'linked', 'Olga', 1), (22, 10, 2, 'linked', 'Paula', 1), (23, 10, NULL, 'placeholder', 'Guille', 1);
                INSERT INTO Game (id, imageUrl, gameAvgDuration, minPlayers, maxPlayers) VALUES (30, '', 30, 1, 6), (31, '', 30, 1, 6);
                INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary)
                VALUES (30, 'en', 'Azul', 'azul', 1), (31, 'en', 'Dixit', 'dixit', 1);
                INSERT INTO OwnedGame (accountId, gameId) VALUES (1, 30), (1, 31);
                INSERT INTO Meet (id, groupId, createdBy, meetDate, isConfirmed, status, timezone) VALUES
                    (60, 10, 1, '2026-10-09T17:00:00.000Z', 0, 'active', 'Europe/Madrid'),
                    (61, 10, 1, '2026-10-16T17:00:00.000Z', 0, 'active', 'Europe/Madrid'),
                    (62, 10, 1, '2026-10-23T17:00:00.000Z', 0, 'active', 'Europe/Madrid'),
                    (63, 10, 1, '2026-10-30T17:00:00.000Z', 0, 'active', 'Europe/Madrid');
                INSERT INTO MeetGame (meetId, gameId, gameStatus) VALUES (62, 30, 'played'), (63, 30, 'planned');
                INSERT INTO MeetAccountGame (meetId, accountId, gameId) VALUES (62, 1, 30), (62, 2, 30);
                INSERT INTO MeetPersonAttendee (meetId, groupPersonId, rsvpStatus, attendanceStatus) VALUES
                    (60, 21, 'accepted', 'attended'), (60, 22, 'accepted', 'attended'), (60, 23, 'accepted', 'attended'),
                    (61, 23, 'accepted', 'attended'), (63, 23, 'accepted', 'attended');
                INSERT INTO MeetAttendee (meetId, accountId, rsvpStatus, attendanceStatus) VALUES
                    (61, 1, 'accepted', 'attended'), (61, 2, 'accepted', 'attended'),
                    (62, 1, 'accepted', 'attended'), (62, 2, 'accepted', 'attended'),
                    (63, 1, 'accepted', 'attended'), (63, 2, 'accepted', 'attended');
            `,
            encoding: 'utf8',
        })

        process.env.NODE_ENV = 'test'
        process.env.TURSO_DATABASE_URL = `file:${testDatabasePath}`
        process.env.TURSO_AUTH_TOKEN = ''
        process.env.UPSTASH_REDIS_REST_DISABLE = 'true'

        const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
            .overrideProvider(ClerkTokenVerifier)
            .useValue(new FakeClerkTokenVerifier())
            .compile()

        app = moduleFixture.createNestApplication()
        await app.init()
    })

    afterAll(async () => {
        await app?.close()
        removeTestDatabase(testDatabasePath)
    })

    type Result = { accountId: number | null; groupPersonId: number | null; isWinner: boolean; score: number | null }
    type Night = {
        plannedGames: Array<number>
        attendeeStatuses: Array<{ accountId: number; attendanceStatus: string }>
        participantStatuses?: Array<{ groupPersonId: number; attendanceStatus: string }>
        gameVotes: Array<{ gameId: number; accountIds: Array<number> }>
        gameResults: Array<{ gameId: number; results: Array<Result> }>
    }
    type Who = 'user_olga' | 'user_pau' | 'user_quim'
    const sql = (statement: string) => execFileSync('sqlite3', [testDatabasePath, statement], { encoding: 'utf8' }).trim()
    const send = (who: Who, method: 'get' | 'patch' | 'post' | 'put', path: string, body?: object) =>
        request(app.getHttpServer())
            [method](`/sessions/${path}`)
            .set({ Authorization: `Bearer ${sessionFor(who)}` })
            .send(body)
    const read = async (id: number) => (await send('user_olga', 'get', String(id)).expect(200)).body as Night
    const history = (id: number, type: string) =>
        sql(`SELECT data FROM GroupActivity WHERE meetId = ${id} AND type = '${type}' ORDER BY id`)
            .split('\n')
            .filter(Boolean)
            .map(data => JSON.parse(data) as object)

    describe('who came', () => {
        const mark = (id: number, body: object, who: Who = 'user_olga') => send(who, 'patch', `${id}/attendance/person`, body)
        const attended = (night: Night) => [
            ...night.attendeeStatuses.filter(row => row.attendanceStatus === 'attended').map(row => `a${row.accountId}`),
            ...(night.participantStatuses ?? []).filter(row => row.attendanceStatus === 'attended').map(row => `p${row.groupPersonId}`),
        ]

        it('keeps whom someone else marked meanwhile, accounts and group people', async () => {
            sql(
                "UPDATE MeetAttendee SET attendanceStatus = 'unknown' WHERE meetId = 61; UPDATE MeetPersonAttendee SET attendanceStatus = 'unknown' WHERE meetId = 61",
            )
            await Promise.all([
                mark(61, { accountId: 1, attended: true }).expect(200),
                mark(61, { accountId: 2, attended: true }, 'user_pau').expect(200),
            ])
            const night = (await mark(61, { groupPersonId: 23, attended: true }, 'user_pau').expect(200)).body as Night

            expect(attended(night)).toEqual(['a1', 'a2', 'p23'])
            expect(night).toEqual(await read(61))
            expect(attended((await mark(61, { accountId: 1, attended: false }).expect(200)).body as Night)).toEqual(['a2', 'p23'])
            expect(history(61, 'session_attendance_changed').at(-1)).toEqual({ attendedAccountIds: [2], attendedPersonIds: [23] })
            // Marking the same again is not news.
            await mark(61, { accountId: 1, attended: false }).expect(200)
            expect(history(61, 'session_attendance_changed')).toHaveLength(4)
        })

        it('keeps as there whoever played, also on a finished night', async () => {
            expect(attended((await mark(62, { accountId: 2, attended: false }).expect(200)).body as Night)).toEqual(['a1', 'a2'])
            sql("UPDATE Meet SET status = 'completed' WHERE id = 60")
            expect(attended((await mark(60, { groupPersonId: 23, attended: false }).expect(200)).body as Night)).toEqual(['p21', 'p22'])
        })

        it('refuses people not invited, unclear requests, other callers and nights not started', async () => {
            await mark(61, { accountId: 3, attended: true }).expect(400)
            await mark(61, { attended: true }).expect(400)
            await mark(61, { accountId: 1, groupPersonId: 23, attended: true }).expect(400)
            await mark(61, { accountId: 1, attended: true }, 'user_quim').expect(403)
            sql("UPDATE Meet SET status = 'scheduled' WHERE id = 63")
            await mark(63, { accountId: 1, attended: true }).expect(400)
            sql("UPDATE Meet SET status = 'active' WHERE id = 63")
        })
    })

    describe('the shortlist', () => {
        const change = (addGameIds: Array<number>, removeGameIds: Array<number>, who: Who = 'user_olga') =>
            send(who, 'patch', '63/shortlist/games', { addGameIds, removeGameIds })

        it('keeps a game proposed meanwhile, with its vote', async () => {
            await send('user_pau', 'post', '63/shortlist/31').expect(201)
            // Olga's page, opened before, only knows about the game she takes off.
            const night = (await change([], [30]).expect(200)).body as Night

            expect(night.plannedGames).toEqual([31])
            expect(night.gameVotes).toEqual([{ gameId: 31, accountIds: [2] }])
            expect(night).toEqual(await read(63))
        })

        it('drops the votes of a game taken off, and records only what changed', async () => {
            await change([30], []).expect(200)
            const before = history(63, 'session_shortlist_changed')
            const night = (await change([30], [31]).expect(200)).body as Night

            expect(night.plannedGames).toEqual([30])
            expect(sql('SELECT COUNT(*) FROM MeetGameVote WHERE meetId = 63 AND gameId = 31')).toBe('0')
            expect(history(63, 'session_shortlist_changed').slice(before.length)).toEqual([{ addedGameIds: [], removedGameIds: [31] }])
            await change([30], [31]).expect(200)
            expect(history(63, 'session_shortlist_changed')).toHaveLength(before.length + 1)
        })

        it('puts back a game unmarked as played, from the editor or as a proposal', async () => {
            const unmark = () => sql("UPDATE MeetGame SET gameStatus = 'skipped' WHERE meetId = 63 AND gameId = 30")

            unmark()
            expect(((await change([30], []).expect(200)).body as Night).plannedGames).toEqual([30])
            unmark()
            await send('user_pau', 'post', '63/shortlist/30').expect(201)
            expect((await read(63)).plannedGames).toEqual([30])
        })

        it('refuses games nobody has, both changes at once, and anyone but the organizer', async () => {
            await change([999], []).expect(400)
            await change([31], [31]).expect(400)
            await change([31], [], 'user_pau').expect(403)
            await send('user_olga', 'patch', '60/shortlist/games', { addGameIds: [31], removeGameIds: [] }).expect(400)

            expect((await read(63)).plannedGames).toEqual([30])
        })
    })

    describe('the results of a game', () => {
        const save = (who: Who, results: Array<object>, previousResults?: Array<object>) =>
            send(who, 'put', '62/games/30/results', { results, previousResults })
        const olga = { accountId: 1, isWinner: true, score: 42 }
        const paula = { accountId: 2, isWinner: true, score: 50 }
        const stored = async () =>
            (await read(62)).gameResults.flatMap(game => game.results.map(({ accountId, score }) => [accountId, score]))

        it('refuses results saved from a form opened before someone else saved others', async () => {
            await save('user_olga', [olga], []).expect(200)
            await save('user_pau', [paula], []).expect(409)
            expect(await stored()).toEqual([[1, 42]])

            await save('user_pau', [{ ...olga, isWinner: false }, paula], [olga]).expect(200)
            expect(await stored()).toEqual([
                [1, 42],
                [2, 50],
            ])
            // Whatever the order, the same results are the same.
            await save('user_olga', [olga], [paula, { ...olga, isWinner: false }]).expect(200)
        })

        it('saves only one of two forms sent at the same moment', async () => {
            const answers = await Promise.all([save('user_olga', [paula], [olga]), save('user_pau', [], [olga])])

            expect(answers.map(answer => answer.status).sort()).toEqual([200, 409])
        })

        it('still replaces them without a check for pages opened before it', async () => {
            await save('user_olga', [olga]).expect(200)
            expect(await stored()).toEqual([[1, 42]])
        })
    })
})
