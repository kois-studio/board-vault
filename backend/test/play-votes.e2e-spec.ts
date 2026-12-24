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
const testDatabasePath = resolve(__dirname, 'play-votes.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

// A vote on What to play is its author's, also in a group with people added by name.
describe('votes on What to play in a group with people (e2e)', () => {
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
        // Olga and Rita are linked people of Fridays; Nil has no account. All three can take part. Olga owns Azul.
        execFileSync('sqlite3', [testDatabasePath], {
            input: `
                INSERT INTO Account (id, email, username, avatar, displayName, clerkUserId, isAdmin, isDeleted) VALUES
                    (1, 'olga@example.test', 'olgaplays', ${avatar}, 'Olga', 'user_olga', 0, 0),
                    (3, 'rita@example.test', 'ritaplays', ${avatar}, 'Rita', 'user_rita', 0, 0);
                INSERT INTO UserGroup (id, name, createdBy) VALUES (10, 'Fridays', 1);
                INSERT INTO GroupMembership (accountId, groupId) VALUES (1, 10), (3, 10);
                INSERT INTO Game (id, imageUrl, gameAvgDuration, minPlayers, maxPlayers) VALUES (1, '', 45, 1, 4);
                INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary) VALUES (1, 'en', 'Azul', 'azul', 1);
                INSERT INTO OwnedGame (accountId, gameId) VALUES (1, 1);
                INSERT INTO GroupPerson (id, groupId, accountId, kind, displayName, createdByAccountId) VALUES
                    (21, 10, 1, 'linked', 'Olga', 1), (23, 10, 3, 'linked', 'Rita', 1), (24, 10, NULL, 'placeholder', 'Nil', 1);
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
    const vote = (clerkUserId: string, feedback: string, participantIds = [21, 23, 24]) =>
        server()
            .post('/play/recommendations/participants/feedback')
            .set(as(clerkUserId))
            .send({ groupId: 10, gameId: 1, participantIds, feedback })
            .expect(201)
    const signals = async (clerkUserId: string) =>
        (await server().get('/play/recommendations/signals?groupId=10').set(as(clerkUserId)).expect(200)).body.signals
    const azulFor = async (groupPersonIds: Array<number>) =>
        (
            await server()
                .post('/play/recommendations/participants')
                .set(as('user_olga'))
                .send({ groupId: 10, groupPersonIds })
                .expect(res => {
                    if (res.status >= 300) throw new Error(`${res.status}`)
                })
        ).body.recommendations[0].explanation

    it('gives your vote back, and shows it to the group as yours', async () => {
        await vote('user_olga', 'interested')

        expect(await signals('user_olga')).toEqual([
            expect.objectContaining({
                gameId: 1,
                interestedCount: 1,
                notForUsCount: 0,
                yourFeedback: 'interested',
                interestedBy: [expect.objectContaining({ id: 1, displayName: 'Olga' })],
            }),
        ])
        expect(await signals('user_rita')).toEqual([expect.objectContaining({ interestedCount: 1, yourFeedback: null })])
    })

    it('counts one vote once, whoever was selected when it was given', async () => {
        expect(await azulFor([21, 23, 24])).toMatchObject({ interestedCount: 1, notForUsCount: 0 })
    })

    it('keeps each vote with its author, and only the latest', async () => {
        await vote('user_rita', 'not_for_us', [21, 24])
        expect(await azulFor([21, 23])).toMatchObject({ interestedCount: 1, notForUsCount: 1 })
        expect(await azulFor([21, 24])).toMatchObject({ interestedCount: 1, notForUsCount: 0 })

        await vote('user_olga', 'not_for_us')
        expect(await azulFor([21, 23])).toMatchObject({ interestedCount: 0, notForUsCount: 2 })
        expect(await signals('user_olga')).toEqual([expect.objectContaining({ notForUsCount: 2, yourFeedback: 'not_for_us' })])
    })

    it('counts nothing for people without an account, who cannot vote', async () => {
        expect(await azulFor([21, 24])).toMatchObject({ interestedCount: 0, notForUsCount: 1 })
        execFileSync('sqlite3', [testDatabasePath], {
            input: 'INSERT INTO GroupPersonGameOwnership (groupPersonId, gameId, enteredByAccountId) VALUES (24, 1, 1);',
            encoding: 'utf8',
        })
        // Olga and Rita voted, and neither is coming.
        expect(await azulFor([24])).toMatchObject({ interestedCount: 0, notForUsCount: 0 })
    })

    it('counts together the votes given before and after the group had people', async () => {
        // The votes so far are from before: two within one second could not be told apart.
        execFileSync('sqlite3', [testDatabasePath], {
            input: "UPDATE RecommendationFeedbackParticipant SET createdAt = datetime('now', '-1 day');",
            encoding: 'utf8',
        })
        await server()
            .post('/play/recommendations/feedback')
            .set(as('user_rita'))
            .send({ groupId: 10, gameId: 1, attendeeIds: [1, 3], feedback: 'interested' })
            .expect(201)
        const [azul] = await signals('user_rita')

        // Rita has one vote, the latest, not one in each table.
        expect(azul).toMatchObject({ interestedCount: 1, notForUsCount: 1, yourFeedback: 'interested' })
    })

    it('forgets the votes of someone who left the group', async () => {
        execFileSync('sqlite3', [testDatabasePath], {
            input: 'DELETE FROM GroupMembership WHERE groupId = 10 AND accountId = 3;',
            encoding: 'utf8',
        })
        expect(await signals('user_olga')).toEqual([expect.objectContaining({ interestedCount: 0, notForUsCount: 1 })])
    })
})
