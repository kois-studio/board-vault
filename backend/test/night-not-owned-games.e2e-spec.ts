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
const testDatabasePath = resolve(__dirname, 'night-not-owned-games.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

// #382: anyone who was at a finished night can say a played game is nobody's in the group, and take it back.
describe('a played game nobody in the group owns (e2e)', () => {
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
        // Olga owns Fridays. Paula's night 70 is over: she, Rita and Samuel were invited, Samuel declined, Tess was not
        // invited. They played Azul (1, nobody's) and Brass (2, Rita's); Carcassonne (3) was shortlisted and skipped.
        // Night 71 is still planned, with Azul on its shortlist. Uma is in another group.
        execFileSync('sqlite3', [testDatabasePath], {
            input: `
                INSERT INTO Account (id, email, username, avatar, displayName, clerkUserId, isAdmin, isDeleted) VALUES
                    (1, 'olga@example.test', 'olgaplays', ${avatar}, 'Olga', 'user_olga', 0, 0),
                    (2, 'pau@example.test', 'pauplays', ${avatar}, 'Paula', 'user_pau', 0, 0),
                    (3, 'rita@example.test', 'ritaplays', ${avatar}, 'Rita', 'user_rita', 0, 0),
                    (4, 'sam@example.test', 'samplays', ${avatar}, 'Samuel', 'user_sam', 0, 0),
                    (5, 'tess@example.test', 'tessplays', ${avatar}, 'Tess', 'user_tess', 0, 0),
                    (6, 'uma@example.test', 'umaplays', ${avatar}, 'Uma', 'user_uma', 0, 0);
                INSERT INTO UserGroup (id, name, createdBy) VALUES (10, 'Fridays', 1), (11, 'Elsewhere', 6);
                INSERT INTO GroupMembership (accountId, groupId) VALUES (1, 10), (2, 10), (3, 10), (4, 10), (5, 10), (6, 11);
                INSERT INTO Game (id, imageUrl, gameAvgDuration, minPlayers, maxPlayers) VALUES
                    (1, '', 45, 2, 4), (2, '', 120, 2, 4), (3, '', 40, 2, 5);
                INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary) VALUES
                    (1, 'en', 'Azul', 'azul', 1), (2, 'en', 'Brass', 'brass', 1), (3, 'en', 'Carcassonne', 'carcassonne', 1);
                INSERT INTO OwnedGame (accountId, gameId) VALUES (3, 2);
                INSERT INTO Meet (id, groupId, createdBy, meetDate, isConfirmed, status, timezone) VALUES
                    (70, 10, 2, '2026-10-09T17:00:00.000Z', 1, 'completed', 'Europe/Madrid'),
                    (71, 10, 2, '2026-12-11T17:00:00.000Z', 0, 'scheduled', 'Europe/Madrid');
                INSERT INTO MeetAttendee (meetId, accountId, rsvpStatus, attendanceStatus) VALUES
                    (70, 2, 'accepted', 'attended'), (70, 3, 'accepted', 'attended'), (70, 4, 'declined', 'unknown'),
                    (71, 2, 'accepted', 'unknown');
                INSERT INTO MeetGame (meetId, gameId, gameStatus) VALUES
                    (70, 1, 'played'), (70, 2, 'played'), (70, 3, 'skipped'), (71, 1, 'planned');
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
    const notOwned = async (clerkUserId = 'user_tess') =>
        (await server().get('/sessions/70').set(as(clerkUserId)).expect(200)).body.notOwnedGameIds as Array<number>
    const setPlayed = (gameStatus: 'played' | 'skipped') =>
        execFileSync('sqlite3', [testDatabasePath], {
            input: `UPDATE MeetGame SET gameStatus = '${gameStatus}' WHERE meetId = 70 AND gameId = 1;`,
            encoding: 'utf8',
        })

    it('starts with nothing answered', async () => {
        expect(await notOwned()).toEqual([])
    })

    it('lets only the people who were there answer', async () => {
        // Declined, not invited, or not in the group at all.
        await server().put('/sessions/70/games/1/not-owned').set(as('user_sam')).expect(403)
        await server().put('/sessions/70/games/1/not-owned').set(as('user_tess')).expect(403)
        await server().put('/sessions/70/games/1/not-owned').set(as('user_uma')).expect(404)
        await server().delete('/sessions/70/games/1/not-owned').set(as('user_tess')).expect(403)
        expect(await notOwned()).toEqual([])
    })

    it('answers only for games played on a finished night', async () => {
        await server().put('/sessions/70/games/3/not-owned').set(as('user_rita')).expect(400)
        await server().put('/sessions/70/games/999/not-owned').set(as('user_rita')).expect(400)
        await server().put('/sessions/71/games/1/not-owned').set(as('user_pau')).expect(400)
        expect(await notOwned()).toEqual([])
    })

    it('stops asking for everyone once one person answers, and asks again once someone takes it back', async () => {
        const answered = (await server().put('/sessions/70/games/1/not-owned').set(as('user_rita')).expect(200)).body

        expect(answered).toEqual({ sessionId: 70, notOwnedGameIds: [1] })
        // Everyone who opens the night reads the answer, members who were not there too.
        expect(await notOwned('user_tess')).toEqual([1])
        // Answering again, or as someone else, keeps one answer.
        await server().put('/sessions/70/games/1/not-owned').set(as('user_pau')).expect(200)
        expect(await notOwned()).toEqual([1])

        // The group owner (an organizer) takes it back, whoever gave it.
        expect((await server().delete('/sessions/70/games/1/not-owned').set(as('user_olga')).expect(200)).body).toEqual({
            sessionId: 70,
            notOwnedGameIds: [],
        })
        expect(await notOwned()).toEqual([])
    })

    it('leaves the answer out while the game is off the night, and counts it again when the game comes back', async () => {
        await server().put('/sessions/70/games/1/not-owned').set(as('user_rita')).expect(200)
        setPlayed('skipped')
        expect(await notOwned()).toEqual([])
        setPlayed('played')
        expect(await notOwned()).toEqual([1])
    })
})
