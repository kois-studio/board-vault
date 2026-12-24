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
const testDatabasePath = resolve(__dirname, 'night-unowned-games.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

// A game stays on the night after its owner takes it off their shelf.
describe('a game on the night that nobody owns any more (e2e)', () => {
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
    const sql = (statement: string) => execFileSync('sqlite3', [testDatabasePath], { input: statement, encoding: 'utf8' })
    const server = () => request(app.getHttpServer())
    const night = async (id: number) => (await server().get(`/sessions/${id}`).set(as('user_olga')).expect(200)).body
    const shortlist = (id: number, plannedGameIds: Array<number>) =>
        server().patch(`/sessions/${id}/shortlist`).set(as('user_olga')).send({ plannedGameIds })
    const play = (id: number, ids: Array<number>) =>
        server()
            .patch(`/sessions/${id}/played-games`)
            .set(as('user_olga'))
            .send({ playedGameIds: ids, games: ids.map(gameId => ({ gameId, participantPersonIds: [21] })) })
    /** Olga and Rita plan with Rita's Azul; then Rita no longer has it. */
    const nightWithoutAzul = async (route: 'scheduled' | 'live'): Promise<number> => {
        sql('INSERT OR IGNORE INTO OwnedGame (accountId, gameId) VALUES (3, 1)')
        const { body } = await server()
            .post(`/sessions/${route}`)
            .set(as('user_olga'))
            .send({
                groupId: 10,
                sessionDate: '2099-10-09T17:00:00.000Z',
                timezone: 'Europe/Madrid',
                groupPersonIds: [21, 23, 24],
                plannedGameIds: [1],
            })
            .expect(201)

        sql('DELETE FROM OwnedGame WHERE gameId = 1')
        return body.sessionId
    }

    it('keeps it while another game joins the shortlist, and lets it go', async () => {
        const id = await nightWithoutAzul('scheduled')

        await shortlist(id, [1, 2]).expect(200)
        expect((await night(id)).plannedGames.sort()).toEqual([1, 2])
        await shortlist(id, [2]).expect(200)
        // Off the night, it is like any other game nobody owns.
        await shortlist(id, [1, 2]).expect(400)
        expect((await night(id)).plannedGames).toEqual([2])
    })

    it('still refuses to add a game nobody in the group owns', async () => {
        const id = await nightWithoutAzul('live')

        await shortlist(id, [1, 3]).expect(400)
        await play(id, [1, 3]).expect(400)
        // Nor one of a person removed from the group, or of another group.
        for (const gameId of [4, 5]) {
            await shortlist(id, [1, gameId]).expect(400)
            await play(id, [1, gameId]).expect(400)
        }
    })

    it('marks it as played, and then another game', async () => {
        const id = await nightWithoutAzul('live')

        await play(id, [1]).expect(200)
        await play(id, [1, 2]).expect(200)
        expect((await night(id)).playedGames.sort()).toEqual([1, 2])
        // Unmarked by mistake, it can be marked again.
        await play(id, [2]).expect(200)
        await play(id, [1, 2]).expect(200)
    })

    it('marks it as played on a night of member accounts too', async () => {
        sql('INSERT OR IGNORE INTO OwnedGame (accountId, gameId) VALUES (3, 1)')
        const { body } = await server()
            .post('/sessions/live')
            .set(as('user_olga'))
            .send({
                groupId: 10,
                sessionDate: '2099-10-09T17:00:00.000Z',
                timezone: 'Europe/Madrid',
                attendeeIds: [1, 3],
                plannedGameIds: [1],
            })
            .expect(201)

        sql('DELETE FROM OwnedGame WHERE gameId = 1')
        const mark = (ids: Array<number>) =>
            server()
                .patch(`/sessions/${body.sessionId}/played-games`)
                .set(as('user_olga'))
                .send({ playedGameIds: ids, games: ids.map(gameId => ({ gameId, participantIds: [1] })) })

        await mark([1]).expect(200)
        await mark([1, 2]).expect(200)
        await mark([1, 3]).expect(400)
    })
})
