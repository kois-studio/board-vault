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
const testDatabasePath = resolve(__dirname, 'games-after-leaving.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

// Someone who left a group counts like an archived person: no shelf of theirs, and nothing recorded for them counts (#461).
describe('the games of someone who left a group (e2e)', () => {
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
        // Olga owns Fridays. Paula has Azul and Dixit on her shelf, and the group recorded Catan for her.
        // Night 60 is planned; night 61 is going on, with Paula there.
        execFileSync('sqlite3', [testDatabasePath], {
            input: `
                INSERT INTO Account (id, email, username, avatar, displayName, clerkUserId, isAdmin, isDeleted) VALUES
                    (1, 'olga@example.test', 'olgaplays', ${avatar}, 'Olga', 'user_olga', 0, 0),
                    (2, 'pau@example.test', 'pauplays', ${avatar}, 'Paula', 'user_pau', 0, 0);
                INSERT INTO UserGroup (id, name, createdBy) VALUES (10, 'Fridays', 1);
                INSERT INTO GroupMembership (accountId, groupId) VALUES (1, 10), (2, 10);
                INSERT INTO GroupPerson (id, groupId, accountId, kind, displayName, createdByAccountId) VALUES
                    (21, 10, 1, 'linked', 'Olga', 1), (22, 10, 2, 'linked', 'Paula', 1), (23, 10, NULL, 'placeholder', 'Guille', 1);
                INSERT INTO Game (id, imageUrl, gameAvgDuration, minPlayers, maxPlayers) VALUES
                    (30, '', 30, 1, 6), (31, '', 30, 1, 6), (32, '', 30, 1, 6), (33, '', 30, 1, 6), (34, '', 30, 1, 6);
                INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary) VALUES
                    (30, 'en', 'Azul', 'azul', 1), (31, 'en', 'Dixit', 'dixit', 1), (32, 'en', 'Catan', 'catan', 1),
                    (33, 'en', 'Root', 'root', 1), (34, 'en', 'Hive', 'hive', 1);
                INSERT INTO GameEdition (id, gameId, languageCode, title, normalizedTitle, isPrimary) VALUES (300, 30, 'es', 'Azulejos', 'azulejos', 0);
                INSERT INTO OwnedGame (accountId, gameId, editionId) VALUES (1, 33, NULL), (2, 30, 300), (2, 31, NULL);
                INSERT INTO GroupPersonGameOwnership (groupPersonId, gameId, status, source, enteredByAccountId) VALUES
                    (21, 34, 'asserted', 'placeholder_setup', 1), (22, 32, 'asserted', 'placeholder_setup', 1);
                INSERT INTO Meet (id, groupId, createdBy, meetDate, isConfirmed, status, timezone) VALUES
                    (60, 10, 1, '2099-10-09T17:00:00.000Z', 0, 'scheduled', 'Europe/Madrid'),
                    (61, 10, 1, '2026-10-16T17:00:00.000Z', 0, 'active', 'Europe/Madrid');
                INSERT INTO MeetPersonAttendee (meetId, groupPersonId, rsvpStatus, attendanceStatus) VALUES
                    (60, 21, 'accepted', 'unknown'), (61, 21, 'accepted', 'attended'), (61, 22, 'accepted', 'attended');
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
    const sql = (statement: string) => execFileSync('sqlite3', [testDatabasePath, statement], { encoding: 'utf8' }).trim()
    const get = async (path: string) => (await request(app.getHttpServer()).get(path).set(as('user_olga')).expect(200)).body
    const gamesOfPaula = async (query = '') => {
        const { people } = (await get(`/groups/10/people${query}`)) as {
            people: Array<{ person: { id: number; standing: string }; ownership: Array<{ gameId: number }> }>
        }
        const paula = people.find(entry => entry.person.id === 22)

        return { standing: paula?.person.standing, games: paula?.ownership.map(entry => entry.gameId) }
    }
    const neverPlayed = async () =>
        ((await get('/groups/10/insights')) as { neverPlayed: Array<{ id: number }> }).neverPlayed.map(game => game.id).sort()
    const want = (gameId: number) => request(app.getHttpServer()).post('/groups/10/acquisition-board').set(as('user_olga')).send({ gameId })
    const shortlist = (night: number, plannedGameIds: Array<number>) =>
        request(app.getHttpServer()).patch(`/sessions/${night}/shortlist`).set(as('user_olga')).send({ plannedGameIds })

    it('counts the games of a member', async () => {
        expect(await gamesOfPaula()).toEqual({ standing: 'member', games: [30, 31, 32] })
        expect(await neverPlayed()).toEqual([30, 31, 32, 33, 34])
        await want(32).expect(400)
        await shortlist(60, [32]).expect(200)
        await shortlist(60, []).expect(200)
    })

    it('no longer shows the shelf of someone who left, only what the group recorded', async () => {
        await request(app.getHttpServer()).delete('/dashboard/users/2/groups/10/members').set(as('user_pau')).expect(200)
        sql('INSERT INTO OwnedGame (accountId, gameId) VALUES (2, 33)')

        expect(await gamesOfPaula()).toEqual({ standing: 'left', games: [32] })
        expect(await gamesOfPaula('?includeArchived=true')).toEqual({ standing: 'left', games: [32] })
        const alone = (await get('/groups/10/people/22/ownership')) as Array<{ gameId: number }>

        expect(alone.map(entry => entry.gameId)).toEqual([32])
    })

    it('no longer counts what the group recorded for them', async () => {
        expect(await neverPlayed()).toEqual([33, 34])
        await shortlist(60, [32]).expect(400)
        await want(32).expect(201)
        await want(30).expect(201)
        // The games of whoever is still in the group count, their own and the recorded ones.
        await want(33).expect(400)
        await want(34).expect(400)

        const board = (await get('/groups/10/acquisition-board')) as Array<{ gameData: { id: number }; ownerCount: number }>

        expect(board.map(entry => [entry.gameData.id, entry.ownerCount])).toEqual([
            [30, 0],
            [32, 0],
        ])
    })

    it('still lets them bring their games to a night going on', async () => {
        await shortlist(61, [30, 32]).expect(200)
    })

    it('no longer says which edition of a game they have, on a night they said they would bring it to', async () => {
        const bringers = async () => ((await get('/sessions/61')) as { gameBringers: Array<object> }).gameBringers
        const paula = { gameId: 30, accountId: null, groupPersonId: 22 }

        sql('UPDATE MeetGame SET broughtByPersonId = 22 WHERE meetId = 61 AND gameId = 30')
        expect(await bringers()).toEqual([{ ...paula, copyTitle: null, copyTitleLanguage: null }])
        sql('INSERT INTO GroupMembership (accountId, groupId) VALUES (2, 10)')
        expect(await bringers()).toEqual([{ ...paula, copyTitle: 'Azulejos', copyTitleLanguage: 'es' }])
    })

    it('counts everything again when they come back', async () => {
        expect(await gamesOfPaula()).toEqual({ standing: 'member', games: [30, 31, 32, 33] })
        expect(await neverPlayed()).toEqual([30, 31, 32, 33, 34])
    })
})
