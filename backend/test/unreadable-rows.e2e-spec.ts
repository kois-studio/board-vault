import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

import { INestApplication, ValidationPipe } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import request from 'supertest'

import { AppModule } from './../src/app.module.js'
import { ClerkTokenVerifier } from './../src/modules/common/auth/clerk-token-verifier.js'
import { FakeClerkTokenVerifier, sessionFor } from './fake-clerk-token-verifier.js'
import { removeTestDatabase } from './remove-test-database.js'

const repositoryRoot = resolve(__dirname, '../..')
const testDatabasePath = resolve(__dirname, 'unreadable-rows.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

// One row that can't be read must never empty a list for everybody, and no write may store such a row.
describe('unreadable rows (e2e)', () => {
    let app: INestApplication

    const sql = (input: string) => execFileSync('sqlite3', [testDatabasePath], { input, encoding: 'utf8' }).replace(/\r\n/g, '\n').trim()

    beforeAll(async () => {
        rmSync(testDatabasePath, { force: true })
        sql(readFileSync(resolve(repositoryRoot, 'database/schema/schema.sql'), 'utf8'))
        execFileSync(process.execPath, [resolve(repositoryRoot, 'database/scripts/migrate.mjs')], {
            cwd: repositoryRoot,
            env: { ...process.env, TURSO_DATABASE_URL: `file:${testDatabasePath}`, TURSO_AUTH_TOKEN: '', MIGRATION_BASELINE: '0005' },
            encoding: 'utf8',
        })
        sql(`
            INSERT INTO Account (id, email, username, avatar, displayName, clerkUserId, isAdmin, isDeleted) VALUES
                (1, 'ada@example.test', 'adaplays', ${avatar}, 'Ada', 'user_ada', 1, 0),
                (2, 'bea@example.test', 'beaplays', ${avatar}, 'Bea', 'user_bea', 0, 0);
            INSERT INTO UserGroup (id, name, createdBy) VALUES (1, 'Example group', 1);
            INSERT INTO GroupMembership (accountId, groupId) VALUES (1, 1), (2, 1);
            INSERT INTO Game (id, imageUrl, gameAvgDuration, minPlayers, maxPlayers) VALUES (1, '', 60, 2, 4), (2, '', 60, 2, 4);
            INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle) VALUES
                (1, 'en', 'Example Game One', 'example-game-one'), (2, 'en', 'Example Game Two', 'example-game-two');
        `)

        process.env.NODE_ENV = 'test'
        process.env.TURSO_DATABASE_URL = `file:${testDatabasePath}`
        process.env.TURSO_AUTH_TOKEN = ''
        process.env.UPSTASH_REDIS_REST_DISABLE = 'true'

        const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
            .overrideProvider(ClerkTokenVerifier)
            .useValue(new FakeClerkTokenVerifier())
            .compile()

        app = moduleFixture.createNestApplication()
        // As in main.ts: every DTO boundary strict.
        app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }))
        await app.init()
    })

    afterAll(async () => {
        await app?.close()
        removeTestDatabase(testDatabasePath)
    })

    beforeEach(() =>
        sql(`
            UPDATE Account SET avatar = ${avatar};
            UPDATE Account SET email = 'bea@example.test' WHERE id = 2;
            DELETE FROM Meet;
            DELETE FROM GameProposal;
            DELETE FROM OwnedGame;
            INSERT INTO OwnedGame (accountId, gameId) VALUES (2, 1), (2, 2);
        `),
    )

    const as = (clerkUserId: string) => ({ Authorization: `Bearer ${sessionFor(clerkUserId)}` })
    const ada = as('user_ada')
    const bea = as('user_bea')
    const http = () => request(app.getHttpServer())

    const memberIds = async () => {
        const { body } = await http().get('/dashboard/users/1/group-overviews').set(ada).expect(200)

        return body[0].members.map((member: { id: number }) => member.id).sort()
    }
    const schedule = (sessionDate: string) =>
        http()
            .post('/sessions/scheduled')
            .set(bea)
            .send({ groupId: 1, sessionDate, timezone: 'UTC', attendeeIds: [1, 2], plannedGameIds: [] })
    const nights = async () => (await http().get('/play/users/1/meets').set(ada).expect(200)).body
    const shelf = async () => (await http().get('/collection/users/2/games').set(bea).expect(200)).body

    it('stores an avatar sent without its optional parts as null, readable by the whole group', async () => {
        const body = { avatar: { type: 'icon', backgroundColor: '#fff', initials: '' } }

        await http().put('/users/2').set(bea).send(body).expect(200)

        expect(JSON.parse(sql('SELECT avatar FROM Account WHERE id = 2;'))).toMatchObject({ iconName: null, emoji: null })
        expect(await memberIds()).toEqual([1, 2])
        await http().get('/auth/clerk/status').set(bea).expect(200)
    })

    it('reads an avatar already stored without its optional parts', async () => {
        sql(`UPDATE Account SET avatar = '{"backgroundColor":"#fff","type":"icon","initials":""}' WHERE id = 2;`)

        expect(await memberIds()).toEqual([1, 2])
        await http().get('/profile/users/2').set(bea).expect(200)
    })

    it.each(['bea&co@example.test', 'josé@example.test', 'bea@müller.example'])('reads an account whose email is %s', async email => {
        sql(`UPDATE Account SET email = '${email}' WHERE id = 2;`)

        expect(await memberIds()).toEqual([1, 2])
        const { body } = await http().get('/profile/users/2').set(bea).expect(200)

        expect(body.email).toBe(email)
    })

    it('leaves out only the account that cannot be read', async () => {
        sql(`UPDATE Account SET avatar = '{"type":"unknown"}' WHERE id = 2;`)

        expect(await memberIds()).toEqual([1])
    })

    it.each(['2027-W05', '20270105', '2027-W05-2T10:00', '2027-01-05T19,5'])('refuses to plan a night on %s', async date => {
        await schedule(date).expect(400)

        expect(sql('SELECT COUNT(*) FROM Meet;')).toBe('0')
    })

    it.each(['2027-01-05T19:30:00.000Z', '2027-01-05T19:30:00+01:00', '2027-01-05'])('still plans a night on %s', async date => {
        await schedule(date).expect(201)

        expect(await nights()).toHaveLength(1)
    })

    it('leaves out only the night whose stored date cannot be read', async () => {
        await schedule('2027-01-05T19:30:00.000Z').expect(201)
        await schedule('2027-01-06T19:30:00.000Z').expect(201)
        sql("UPDATE Meet SET meetDate = '2027-W05' WHERE id = (SELECT MIN(id) FROM Meet);")

        expect(await nights()).toHaveLength(1)
    })

    it.each(['2021-W05', '20210101'])('refuses the purchase date %s', async purchaseDate => {
        await http().patch('/collection/users/2/games/1/ownership').set(bea).send({ purchaseDate }).expect(400)

        expect(await shelf()).toHaveLength(2)
    })

    it('keeps a game whose stored purchase date cannot be read, without the date', async () => {
        sql("UPDATE OwnedGame SET purchaseDate = '2021-W05' WHERE accountId = 2 AND gameId = 1;")

        expect(await shelf()).toHaveLength(2)
    })

    it.each([
        { gameAvgDuration: 1441 },
        { gameAvgDuration: 1e17 },
        { gameAvgDuration: 1e300 },
        { minPlayers: 101 },
        { minPlayers: 1e17 },
        { maxPlayers: 101 },
        { maxPlayers: 1e17 },
    ])('refuses a proposal with %o and keeps the lists readable', async numbers => {
        await http()
            .post('/profile/users/2/proposals')
            .set(bea)
            .send({ title: 'Example Proposal', ...numbers })
            .expect(400)

        await http().get('/admin/proposals').set(ada).expect(200)
        await http().get('/profile/users/2/proposals').set(bea).expect(200)
    })

    it('accepts a proposal at the limits', async () => {
        const numbers = { gameAvgDuration: 1440, minPlayers: 100, maxPlayers: 100 }

        await http()
            .post('/profile/users/2/proposals')
            .set(bea)
            .send({ title: 'Example Proposal', ...numbers })
            .expect(201)
    })
})
