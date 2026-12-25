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
const testDatabasePath = resolve(__dirname, 'night-player-count.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

// Marking a game as played answers who played it as reading the night does: each player once.
describe('players of a game just marked as played (e2e)', () => {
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
    type Played = { playedGameParticipants: Players; playedGamePersonParticipants?: Players }
    const auth = { Authorization: `Bearer ${sessionFor('user_olga')}` }
    const mark = async (sessionId: number, games: Array<object>, playedGameIds: Array<number>) =>
        (
            await request(app.getHttpServer())
                .patch(`/sessions/${sessionId}/played-games`)
                .set(auth)
                .send({ playedGameIds, games })
                .expect(200)
        ).body as Played
    const read = async (sessionId: number) =>
        (await request(app.getHttpServer()).get(`/sessions/${sessionId}`).set(auth).expect(200)).body as Played
    /** Those with players, whatever the order: an empty list and none at all both mean nobody. */
    const players = (list: Players | undefined) =>
        Object.fromEntries(
            (list ?? [])
                .filter(game => game.participantIds.length > 0)
                .map(game => [game.gameId, [...game.participantIds].sort((a, b) => a - b)]),
        )

    it('names group people once, not also as accounts', async () => {
        const first = await mark(60, [{ gameId: 30, participantPersonIds: [21, 22, 23] }], [30])

        expect(first.playedGameParticipants).toEqual([{ gameId: 30, participantIds: [] }])
        expect(players(first.playedGamePersonParticipants)).toEqual({ 30: [21, 22, 23] })

        const both = await mark(
            60,
            [
                { gameId: 30, participantPersonIds: [21, 23] },
                { gameId: 31, participantPersonIds: [22] },
            ],
            [30, 31],
        )
        const night = await read(60)

        expect(players(both.playedGamePersonParticipants)).toEqual({ 30: [21, 23], 31: [22] })
        expect(players(night.playedGamePersonParticipants)).toEqual(players(both.playedGamePersonParticipants))
        expect(players(night.playedGameParticipants)).toEqual(players(both.playedGameParticipants))
    })

    it('keeps accounts and group people apart on a night with both', async () => {
        const saved = await mark(61, [{ gameId: 30, participantIds: [1, 2], participantPersonIds: [23] }], [30])
        const night = await read(61)

        expect(players(saved.playedGameParticipants)).toEqual({ 30: [1, 2] })
        expect(players(saved.playedGamePersonParticipants)).toEqual({ 30: [23] })
        expect(players(night.playedGameParticipants)).toEqual({ 30: [1, 2] })
        expect(players(night.playedGamePersonParticipants)).toEqual({ 30: [23] })
    })

    it('keeps the accounts and their results when only the group people are sent', async () => {
        await mark(61, [{ gameId: 30, participantIds: [1, 2], participantPersonIds: [23] }], [30])
        await request(app.getHttpServer())
            .put('/sessions/61/games/30/results')
            .set(auth)
            .send({ results: [{ accountId: 1, isWinner: true, score: 12 }] })
            .expect(200)

        const saved = await mark(
            61,
            [
                { gameId: 30, participantPersonIds: [23] },
                { gameId: 31, participantPersonIds: [23] },
            ],
            [30, 31],
        )
        const night = await read(61)

        expect(saved.playedGameParticipants).toEqual([
            { gameId: 30, participantIds: [1, 2] },
            { gameId: 31, participantIds: [] },
        ])
        expect(players(night.playedGameParticipants)).toEqual({ 30: [1, 2] })
        expect(players(night.playedGamePersonParticipants)).toEqual({ 30: [23], 31: [23] })
        expect(JSON.stringify(night)).toContain('"score":12')
    })

    it('keeps a game only accounts played when another is marked, and still needs a player for a new one', async () => {
        await mark(63, [{ gameId: 30, participantIds: [1, 2] }], [30])
        const saved = await mark(63, [{ gameId: 30 }, { gameId: 31, participantPersonIds: [23] }], [30, 31])

        expect(players(saved.playedGameParticipants)).toEqual({ 30: [1, 2] })
        expect(saved.playedGamePersonParticipants).toEqual([
            { gameId: 30, participantIds: [] },
            { gameId: 31, participantIds: [23] },
        ])

        await mark(63, [{ gameId: 30, participantIds: [2] }], [30])
        await request(app.getHttpServer())
            .patch('/sessions/63/played-games')
            .set(auth)
            .send({ playedGameIds: [30, 31], games: [{ gameId: 30 }, { gameId: 31 }] })
            .expect(400)
        expect(players((await read(63)).playedGameParticipants)).toEqual({ 30: [2] })
    })

    it('names the accounts on a night without group people', async () => {
        const saved = await mark(62, [{ gameId: 30, participantIds: [1, 2] }], [30])

        expect(players(saved.playedGameParticipants)).toEqual({ 30: [1, 2] })
        expect(players(saved.playedGamePersonParticipants)).toEqual({})
        expect(players((await read(62)).playedGameParticipants)).toEqual({ 30: [1, 2] })
    })
})
