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
const testDatabasePath = resolve(__dirname, 'night-games-one-by-one.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

// Two people record the same live night from pages read at different moments (#459).
describe('two people recording the same live night (e2e)', () => {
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
                    (2, 'pau@example.test', 'pauplays', ${avatar}, 'Paula', 'user_pau', 0, 0);
                INSERT INTO UserGroup (id, name, createdBy) VALUES (10, 'Fridays', 1);
                INSERT INTO GroupMembership (accountId, groupId) VALUES (1, 10), (2, 10);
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

    type Players = Array<{ gameId: number; participantIds: Array<number> }>
    type Result = { accountId: number | null; groupPersonId: number | null; isWinner: boolean; score: number | null }
    type Night = {
        playedGames: Array<number>
        skippedGames: Array<number>
        playedGameParticipants: Players
        playedGamePersonParticipants?: Players
        gameResults: Array<{ gameId: number; results: Array<Result> }>
    }
    type Who = 'user_olga' | 'user_pau'
    const send = (who: Who, method: 'get' | 'put' | 'patch' | 'delete', path: string, body?: object) =>
        request(app.getHttpServer())
            [method](`/sessions/${path}`)
            .set({ Authorization: `Bearer ${sessionFor(who)}` })
            .send(body)
    const read = async (sessionId: number) => (await send('user_olga', 'get', String(sessionId)).expect(200)).body as Night
    const saveWinner = (sessionId: number, winner: object) =>
        send('user_olga', 'put', `${sessionId}/games/30/results`, { results: [{ ...winner, isWinner: true, score: 42 }] }).expect(200)
    const history = (sessionId: number) =>
        Number(
            execFileSync('sqlite3', [testDatabasePath, `SELECT COUNT(*) FROM GroupActivity WHERE meetId = ${sessionId}`], {
                encoding: 'utf8',
            }),
        )

    it.each([
        ['accounts', 62, { participantIds: [1, 2] }, { accountId: 1 }],
        ['group people', 60, { participantPersonIds: [21, 22, 23] }, { groupPersonId: 23 }],
        ['both', 61, { participantIds: [1, 2], participantPersonIds: [23] }, { groupPersonId: 23 }],
    ])('keeps a game, its players and its results when someone else marks another: %s', async (_night, id, players, winner) => {
        await send('user_olga', 'put', `${id}/played-games/30`, players).expect(200)
        await saveWinner(id, winner)
        const before = await read(id)

        // Paula's page was opened before all that: it only knows about the game she marks.
        const saved = (await send('user_pau', 'put', `${id}/played-games/31`, players).expect(200)).body as Night

        expect(saved.playedGames).toEqual([30, 31])
        expect(saved.skippedGames).toEqual([])
        expect(saved.gameResults).toEqual(before.gameResults)
        expect(saved.gameResults[0]?.results).toEqual([expect.objectContaining({ ...winner, isWinner: true, score: 42 })])
        expect(saved).toEqual(await read(id))

        // Marking the first one too, as her page still offers it, changes nothing.
        const entries = history(id)
        const again = (await send('user_pau', 'put', `${id}/played-games/30`, players).expect(200)).body as Night

        expect(again).toEqual(saved)
        expect(history(id)).toBe(entries)
    })

    it('keeps a player added meanwhile, with their result, when another one changes', async () => {
        await send('user_olga', 'put', '63/played-games/30', { participantIds: [1] }).expect(200)
        await send('user_olga', 'patch', '63/played-games/30/players', { accountId: 2, played: true }).expect(200)
        await saveWinner(63, { accountId: 2 })

        const saved = (await send('user_pau', 'patch', '63/played-games/30/players', { groupPersonId: 23, played: true }).expect(200))
            .body as Night

        expect(saved.playedGameParticipants).toEqual([{ gameId: 30, participantIds: [1, 2] }])
        expect(saved.playedGamePersonParticipants).toEqual([{ gameId: 30, participantIds: [23] }])
        expect(saved.gameResults[0]?.results).toEqual([expect.objectContaining({ accountId: 2, score: 42 })])

        // Taking a player out takes their result, and only theirs.
        const without = (await send('user_pau', 'patch', '63/played-games/30/players', { accountId: 2, played: false }).expect(200))
            .body as Night

        expect(without.playedGameParticipants).toEqual([{ gameId: 30, participantIds: [1] }])
        expect(without.gameResults).toEqual([])
    })

    it('never leaves a played game without players, even when each of two people takes one out', async () => {
        await send('user_olga', 'delete', '62/played-games/30').expect(200)
        await send('user_olga', 'put', '62/played-games/30', { participantIds: [1, 2] }).expect(200)
        await send('user_olga', 'patch', '62/played-games/30/players', { accountId: 1, played: false }).expect(200)
        await send('user_pau', 'patch', '62/played-games/30/players', { accountId: 2, played: false }).expect(400)

        expect((await read(62)).playedGameParticipants.find(game => game.gameId === 30)?.participantIds).toEqual([2])
    })

    it('keeps both games when two people mark one at the same moment', async () => {
        const players = { participantPersonIds: [21, 22] }

        await send('user_olga', 'delete', '60/played-games/30').expect(200)
        await send('user_olga', 'delete', '60/played-games/31').expect(200)
        await Promise.all([
            send('user_olga', 'put', '60/played-games/30', players).expect(200),
            send('user_pau', 'put', '60/played-games/31', players).expect(200),
        ])

        expect([...(await read(60)).playedGames].sort((a, b) => a - b)).toEqual([30, 31])
    })

    it('unmarks one game only, and refuses a player of a game no longer played', async () => {
        const before = await read(62)
        const saved = (await send('user_pau', 'delete', '62/played-games/30').expect(200)).body as Night

        expect(before.playedGames).toEqual([31, 30])
        expect(saved.playedGames).toEqual([31])
        expect(saved.skippedGames).toEqual([30])
        await send('user_olga', 'patch', '62/played-games/30/players', { accountId: 1, played: true }).expect(409)
        // Unmarked by both: the second time changes nothing.
        const entries = history(62)

        await send('user_olga', 'delete', '62/played-games/30').expect(200)
        expect(history(62)).toBe(entries)
    })

    it('refuses a game nobody has, a game without players, and players who are not invited', async () => {
        await send('user_olga', 'put', '62/played-games/999', { participantIds: [1] }).expect(400)
        await send('user_olga', 'put', '62/played-games/30', {}).expect(400)
        await send('user_olga', 'put', '62/played-games/30', { participantPersonIds: [23] }).expect(400)
        await send('user_olga', 'patch', '62/played-games/31/players', { groupPersonId: 23, played: true }).expect(400)
        await send('user_olga', 'patch', '62/played-games/31/players', { accountId: 1, groupPersonId: 23, played: true }).expect(400)
        await send('user_olga', 'patch', '62/played-games/31/players', { played: true }).expect(400)
    })

    it('only lets people coming to a night going on change it', async () => {
        const sql = (statement: string) => execFileSync('sqlite3', [testDatabasePath, statement], { encoding: 'utf8' })

        sql("UPDATE MeetAttendee SET rsvpStatus = 'declined' WHERE meetId = 62 AND accountId = 2")
        await send('user_pau', 'put', '62/played-games/30', { participantIds: [1] }).expect(403)
        await send('user_pau', 'delete', '62/played-games/31').expect(403)
        await send('user_pau', 'patch', '62/played-games/31/players', { accountId: 1, played: false }).expect(403)

        sql("UPDATE Meet SET status = 'completed' WHERE id = 62")
        await send('user_olga', 'delete', '62/played-games/31').expect(400)
        expect((await read(62)).playedGames).toEqual([31])
    })

    it('leaves a night whose plays are kept one by one to its editor', async () => {
        execFileSync('sqlite3', [testDatabasePath], {
            input: `INSERT INTO MeetPlay (meetId, position, gameId, details) VALUES
                (63, 0, 30, '{"gameId":30,"participantIds":[1],"outcome":"team_win"}');`,
        })
        const before = await read(63)

        await send('user_olga', 'put', '63/played-games/31', { participantIds: [1] }).expect(409)
        await send('user_olga', 'delete', '63/played-games/30').expect(409)
        expect(await read(63)).toEqual(before)
    })
})
