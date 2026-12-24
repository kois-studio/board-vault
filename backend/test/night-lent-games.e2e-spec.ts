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
const testDatabasePath = resolve(__dirname, 'night-lent-games.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

// A night can have a game that only someone not invited owns: they may lend it.
describe('a game nobody invited owns (e2e)', () => {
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
        // Fridays has Olga (its owner), Rita and Nil, who has no account. Rita has Azul, Nil has Brass, nobody has Catan.
        execFileSync('sqlite3', [testDatabasePath], {
            input: `
                INSERT INTO Account (id, email, username, avatar, displayName, clerkUserId, isAdmin, isDeleted) VALUES
                    (1, 'olga@example.test', 'olgaplays', ${avatar}, 'Olga', 'user_olga', 0, 0),
                    (3, 'rita@example.test', 'ritaplays', ${avatar}, 'Rita', 'user_rita', 0, 0);
                INSERT INTO UserGroup (id, name, createdBy) VALUES (10, 'Fridays', 1);
                INSERT INTO GroupMembership (accountId, groupId) VALUES (1, 10), (3, 10);
                INSERT INTO Game (id, imageUrl, gameAvgDuration, minPlayers, maxPlayers) VALUES
                    (1, '', 45, 1, 4), (2, '', 90, 1, 4), (3, '', 60, 1, 4), (4, '', 60, 1, 4), (5, '', 60, 1, 4);
                INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary) VALUES
                    (1, 'en', 'Azul', 'azul', 1), (2, 'en', 'Brass', 'brass', 1), (3, 'en', 'Catan', 'catan', 1),
                    (4, 'en', 'Dixit', 'dixit', 1), (5, 'en', 'Everdell', 'everdell', 1);
                INSERT INTO OwnedGame (accountId, gameId) VALUES (3, 1);
                INSERT INTO GroupPerson (id, groupId, accountId, kind, displayName, createdByAccountId) VALUES
                    (21, 10, 1, 'linked', 'Olga', 1), (23, 10, 3, 'linked', 'Rita', 1), (24, 10, NULL, 'placeholder', 'Nil', 1);
                INSERT INTO GroupPersonGameOwnership (groupPersonId, gameId, enteredByAccountId) VALUES (24, 2, 1);
                -- Dixit belongs to someone removed from Fridays, Everdell to someone in another group.
                INSERT INTO UserGroup (id, name, createdBy) VALUES (11, 'Sundays', 3);
                INSERT INTO GroupPerson (id, groupId, accountId, kind, displayName, createdByAccountId, status) VALUES
                    (25, 10, NULL, 'placeholder', 'Gone', 1, 'archived'), (26, 11, NULL, 'placeholder', 'Sunday', 3, 'active');
                INSERT INTO GroupPersonGameOwnership (groupPersonId, gameId, enteredByAccountId) VALUES (25, 4, 1), (26, 5, 3);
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

    const as = (clerkUserId: string) => ({ Authorization: `Bearer ${sessionFor(clerkUserId)}` })
    const server = () => request(app.getHttpServer())
    // Only Olga is invited, and she owns nothing.
    const plan = (plannedGameIds: Array<number>, route = 'scheduled') =>
        server()
            .post(`/sessions/${route}`)
            .set(as('user_olga'))
            .send({ groupId: 10, sessionDate: '2099-10-09T17:00:00.000Z', timezone: 'Europe/Madrid', groupPersonIds: [21], plannedGameIds })
    const night = async (id: number) => (await server().get(`/sessions/${id}`).set(as('user_olga')).expect(200)).body

    it('plans the night with games of a member and of a person who are not invited', async () => {
        const planned = await plan([1, 2])

        expect(planned.body).toEqual({ sessionId: expect.any(Number), status: 'scheduled' })
        expect((await night(planned.body.sessionId)).plannedGames).toEqual([1, 2])
    })

    it('still refuses a game nobody in the group owns', async () => {
        expect((await plan([1, 3])).status).toBe(400)
        expect((await plan([3], 'live')).status).toBe(400)
        expect((await plan([4])).status).toBe(400)
        expect((await plan([5])).status).toBe(400)
    })

    it('starts a night on the spot with one, and marks another as played', async () => {
        const { sessionId } = (await plan([1], 'live').expect(201)).body
        const play = (gameId: number) =>
            server()
                .patch(`/sessions/${sessionId}/played-games`)
                .set(as('user_olga'))
                .send({ playedGameIds: [gameId], games: [{ gameId, participantPersonIds: [21] }] })

        await play(2).expect(200)
        expect((await night(sessionId)).playedGames).toEqual([2])
        await play(3).expect(400)
    })
})
