import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

import { createClient, type Client } from '@libsql/client'
import { INestApplication } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import request from 'supertest'

import { AppModule } from './../src/app.module.js'
import { ClerkTokenVerifier } from './../src/modules/common/auth/clerk-token-verifier.js'
import { FakeClerkTokenVerifier, sessionFor } from './fake-clerk-token-verifier.js'
import { removeTestDatabase } from './remove-test-database.js'

const repositoryRoot = resolve(__dirname, '../..')
const testDatabasePath = resolve(__dirname, 'night-play-order.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

// Catalogue ids run opposite to the order the games are played in: C (30) first, then B (20), then A (10).
const C = 30
const B = 20
const A = 10

/** A night's games show in the order they were played, whatever their catalogue ids (#379). */
describe('the order a night was played in (e2e)', () => {
    let app: INestApplication
    let database: Client
    let groupId: number

    beforeAll(async () => {
        rmSync(testDatabasePath, { force: true })
        const schema = readFileSync(resolve(repositoryRoot, 'database/schema/schema.sql'), 'utf8')

        execFileSync('sqlite3', [testDatabasePath], { input: schema, encoding: 'utf8' })
        execFileSync(process.execPath, [resolve(repositoryRoot, 'database/scripts/migrate.mjs')], {
            cwd: repositoryRoot,
            env: { ...process.env, TURSO_DATABASE_URL: `file:${testDatabasePath}`, TURSO_AUTH_TOKEN: '', MIGRATION_BASELINE: '0005' },
            encoding: 'utf8',
        })
        execFileSync('sqlite3', [testDatabasePath], {
            input: `
                PRAGMA foreign_keys = ON;
                INSERT INTO Account (id, email, username, avatar, displayName, clerkUserId)
                VALUES
                    (1, 'organizer@example.test', 'organizer', ${avatar}, 'Organizer', 'user_organizer'),
                    (2, 'member@example.test', 'member', ${avatar}, 'Member', 'user_member');
                INSERT INTO Game (id, imageUrl, gameAvgDuration, minPlayers, maxPlayers)
                VALUES (${A}, '', 30, 1, 6), (${B}, '', 30, 1, 6), (${C}, '', 30, 1, 6), (40, '', 30, 1, 6);
                INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary)
                VALUES (${A}, 'en', 'Game A', 'game a', 1), (${B}, 'en', 'Game B', 'game b', 1),
                    (${C}, 'en', 'Game C', 'game c', 1), (40, 'en', 'Game D', 'game d', 1);
                INSERT INTO OwnedGame (accountId, gameId) VALUES (2, ${A}), (2, ${B}), (2, ${C}), (2, 40);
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
        database = createClient({ url: `file:${testDatabasePath}` })

        const created = await request(app.getHttpServer())
            .post('/dashboard/users/1/groups/create/group_order')
            .set(withAuth)
            .send({})
            .expect(201)

        groupId = Number(created.body.groupId)
        await database.execute({ sql: 'INSERT INTO GroupMembership (accountId, groupId) VALUES (2, ?)', args: [groupId] })
    })

    afterAll(async () => {
        await app?.close()
        database?.close()
        removeTestDatabase(testDatabasePath)
    })

    const withAuth = { Authorization: `Bearer ${sessionFor('user_organizer')}` }
    const get = (path: string) => request(app.getHttpServer()).get(path).set(withAuth)
    const play = (gameId: number, participantIds = [1, 2]) => ({ gameId, participantIds })

    async function record(games: Array<{ gameId: number; participantIds: Array<number> }>, day: string): Promise<number> {
        const created = await request(app.getHttpServer())
            .post('/sessions')
            .set(withAuth)
            .send({ groupId, sessionDate: `${day}T12:00:00.000Z`, timezone: 'Europe/Madrid', attendeeIds: [1, 2], games })
            .expect(201)

        return Number(created.body.sessionId)
    }

    /** The night's games as the night page, History and the correction form read them. */
    async function shownOrder(sessionId: number) {
        const night = (await get(`/sessions/${sessionId}`).expect(200)).body
        const history = (await get(`/play/users/1/history/page?groupId=${groupId}&limit=50`).expect(200)).body
        const entry = history.entries.find((record: { meetData: { id: number } }) => record.meetData.id === sessionId)
        const recording = (await get(`/sessions/${sessionId}/recording`).expect(200)).body

        return {
            night: night.playedGames as Array<number>,
            history: entry ? (entry.gamesPlayed as Array<{ gameData: { id: number } }>).map(game => game.gameData.id) : undefined,
            recording: (recording.games as Array<{ gameId: number }>).map(game => game.gameId),
        }
    }

    async function storedOrder(sessionId: number) {
        const rows = await database.execute({
            sql: "SELECT gameId, playOrder FROM MeetGame WHERE meetId = ? AND gameStatus = 'played' ORDER BY playOrder",
            args: [sessionId],
        })

        return rows.rows.map(row => [Number(row.gameId), row.playOrder === null ? null : Number(row.playOrder)])
    }

    it('shows a recorded night in the order its games were entered, everywhere', async () => {
        const id = await record([play(C, [1]), play(B), play(A, [2])], '2026-11-01')

        expect(await shownOrder(id)).toEqual({ night: [C, B, A], history: [C, B, A], recording: [C, B, A] })
        expect(await storedOrder(id)).toEqual([
            [C, 0],
            [B, 1],
            [A, 2],
        ])
    })

    it('keeps a game played twice in the place of its first play, with its plays together', async () => {
        const id = await record([play(B), play(C, [1]), play(B, [2]), play(A)], '2026-11-02')
        const shown = await shownOrder(id)

        expect(shown.night).toEqual([B, C, A])
        expect(shown.history).toEqual([B, C, A])
        expect(shown.recording).toEqual([B, B, C, A])
        const history = (await get(`/play/users/1/history/page?groupId=${groupId}&limit=50`).expect(200)).body
        const entry = history.entries.find((record: { meetData: { id: number } }) => record.meetData.id === id)

        expect(entry.gamesPlayed.map((game: { playCount?: number }) => game.playCount ?? 1)).toEqual([2, 1, 1])
    })

    it('saves the order a correction gives, and keeps it when results are saved for one play', async () => {
        const id = await record([play(C), play(B), play(A)], '2026-11-03')
        const read = (await get(`/sessions/${id}/recording`).expect(200)).body

        await request(app.getHttpServer())
            .put(`/sessions/${id}/recording`)
            .set(withAuth)
            .send({ ...read, games: [play(A), play(C), play(B)] })
            .expect(200)
        expect(await shownOrder(id)).toEqual({ night: [A, C, B], history: [A, C, B], recording: [A, C, B] })

        const corrected = (await get(`/sessions/${id}/recording`).expect(200)).body

        // Results for the second play (Game C) leave the order as it is.
        await request(app.getHttpServer())
            .put(`/sessions/${id}/plays/1/results`)
            .set(withAuth)
            .send({ revision: corrected.revision, results: [{ accountId: 2, isWinner: true }] })
            .expect(200)
        expect(await shownOrder(id)).toEqual({ night: [A, C, B], history: [A, C, B], recording: [A, C, B] })
        const after = (await get(`/sessions/${id}/recording`).expect(200)).body

        expect(after.games[1]).toMatchObject({ gameId: C, results: [{ accountId: 2, isWinner: true }] })
        expect(await storedOrder(id)).toEqual([
            [A, 0],
            [C, 1],
            [B, 2],
        ])
    })

    it('puts a game marked on a live night after the ones already played, whatever order the list is sent in', async () => {
        const started = await request(app.getHttpServer())
            .post('/sessions/live')
            .set(withAuth)
            .send({
                groupId,
                sessionDate: '2026-11-04T18:00:00.000Z',
                timezone: 'Europe/Madrid',
                attendeeIds: [1, 2],
                plannedGameIds: [],
            })
            .expect(201)
        const id = Number(started.body.sessionId)
        const mark = async (gameIds: Array<number>) =>
            (
                await request(app.getHttpServer())
                    .patch(`/sessions/${id}/played-games`)
                    .set(withAuth)
                    .send({ playedGameIds: gameIds, games: gameIds.map(gameId => play(gameId)) })
                    .expect(200)
            ).body.playedGameIds as Array<number>

        expect(await mark([C])).toEqual([C])
        expect(await mark([B, C])).toEqual([C, B])
        expect(await mark([A, B, C])).toEqual([C, B, A])
        expect((await shownOrder(id)).night).toEqual([C, B, A])

        // Unmarked and marked again, a game goes last; the others close up.
        expect(await mark([C, A])).toEqual([C, A])
        expect(await mark([B, C, A])).toEqual([C, A, B])
        expect(await storedOrder(id)).toEqual([
            [C, 0],
            [A, 1],
            [B, 2],
        ])
    })

    it('keeps the order nights recorded before it showed, and adds a game played on them last', async () => {
        const meet = await database.execute({
            sql: "INSERT INTO Meet (groupId, createdBy, meetDate, isConfirmed, status, timezone) VALUES (?, 1, '2026-10-20T18:00:00.000Z', 0, 'active', 'Europe/Madrid')",
            args: [groupId],
        })
        const id = Number(meet.lastInsertRowid)

        await database.batch([
            {
                sql: "INSERT INTO MeetAttendee (meetId, accountId, rsvpStatus, attendanceStatus) VALUES (?, 1, 'accepted', 'attended'), (?, 2, 'accepted', 'attended')",
                args: [id, id],
            },
            { sql: "INSERT INTO MeetGame (meetId, gameId, gameStatus) VALUES (?, ?, 'played'), (?, ?, 'played')", args: [id, C, id, A] },
            { sql: 'INSERT INTO MeetAccountGame (meetId, accountId, gameId) VALUES (?, 1, ?), (?, 1, ?)', args: [id, C, id, A] },
        ])
        // No order stored: catalogue order, as before.
        expect((await get(`/sessions/${id}`).expect(200)).body.playedGames).toEqual([A, C])

        const added = await request(app.getHttpServer())
            .patch(`/sessions/${id}/played-games`)
            .set(withAuth)
            .send({ playedGameIds: [B, A, C], games: [play(B), play(A, [1]), play(C, [1])] })
            .expect(200)

        expect(added.body.playedGameIds).toEqual([A, C, B])
        expect(await storedOrder(id)).toEqual([
            [A, 0],
            [C, 1],
            [B, 2],
        ])
    })

    it('keeps a game marked played without a play after the night’s other games', async () => {
        const id = await record([play(C), play(A)], '2026-11-05')

        // Older nights can hold a game marked played with no play: the per-account route, now gone, made them.
        await database.batch([
            { sql: "UPDATE Meet SET status = 'active' WHERE id = ?", args: [id] },
            { sql: "INSERT INTO MeetGame (meetId, gameId, gameStatus, playOrder) VALUES (?, ?, 'played', 2)", args: [id, B] },
            { sql: 'INSERT INTO MeetAccountGame (meetId, accountId, gameId) VALUES (?, 1, ?)', args: [id, B] },
        ])
        expect((await get(`/sessions/${id}`).expect(200)).body.playedGames).toEqual([C, A, B])

        // Saving results rewrites the plays; the game marked without a play keeps its place after them.
        const read = (await get(`/sessions/${id}/recording`).expect(200)).body

        await request(app.getHttpServer())
            .put(`/sessions/${id}/plays/0/results`)
            .set(withAuth)
            .send({ revision: read.revision, results: [{ accountId: 1, isWinner: true }] })
            .expect(200)
        expect((await get(`/sessions/${id}`).expect(200)).body.playedGames).toEqual([C, A, B])
        expect(await storedOrder(id)).toEqual([
            [C, 0],
            [A, 1],
            [B, 2],
        ])
    })

    it('still counts each play and win once in the group standings', async () => {
        const insights = (await get(`/groups/${groupId}/insights`).expect(200)).body
        const standing = (accountId: number) => insights.standings.find((person: { accountId: number }) => person.accountId === accountId)

        // Completed nights only (2 + 3 + 3 plays each); the one win is the member's Game C after the correction.
        expect(standing(1)).toMatchObject({ gamesPlayed: 8, wins: 0 })
        expect(standing(2)).toMatchObject({ gamesPlayed: 8, wins: 1 })
    })
})
