import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

import { createClient, type Client } from '@libsql/client'
import { INestApplication } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import request from 'supertest'

import { AppModule } from './../src/app.module.js'
import { ClerkIdentityService } from './../src/modules/common/auth/clerk-identity.service.js'
import { ClerkTokenVerifier } from './../src/modules/common/auth/clerk-token-verifier.js'
import { FakeClerkTokenVerifier, sessionFor } from './fake-clerk-token-verifier.js'
import { removeTestDatabase } from './remove-test-database.js'

const repositoryRoot = resolve(__dirname, '../..')
const testDatabasePath = resolve(__dirname, 'invite-again.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`
const NAMES: Record<number, string> = { 2: 'olga', 3: 'pau', 4: 'rita', 5: 'tess', 6: 'uma' }

/**
 * Inviting someone again: a member, or anyone with an invitation still waiting, is refused and nothing is
 * written; an expired, withdrawn or declined invitation does not stop a new one. Olga owns Fridays (10), where
 * Paula and Rita are members, and Solo (20).
 */
describe('inviting someone again (e2e)', () => {
    let app: INestApplication
    let database: Client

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
                INSERT INTO Account (id, email, username, avatar, displayName, clerkUserId, isAdmin, isDeleted) VALUES
                    (2, 'olga@example.test', 'olgaplays', ${avatar}, 'Olga', 'user_olga', 0, 0),
                    (3, 'pau@example.test', 'pauplays', ${avatar}, 'Paula', 'user_pau', 0, 0),
                    (4, 'rita@example.test', 'ritaplays', ${avatar}, 'Rita', 'user_rita', 0, 0),
                    (5, 'tess@example.test', 'tessplays', ${avatar}, 'Tess', 'user_tess', 0, 0),
                    (6, 'uma@example.test', 'umaplays', ${avatar}, 'Uma', 'user_uma', 0, 0);
                INSERT INTO UserGroup (id, name, createdBy) VALUES (10, 'Fridays', 2), (20, 'Solo', 2);
                INSERT INTO GroupMembership (accountId, groupId) VALUES (2, 10), (3, 10), (4, 10), (2, 20);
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
        const clerk = app.get(ClerkIdentityService)

        clerk.deleteClerkUser = async () => undefined
        database = createClient({ url: `file:${testDatabasePath}` })
    })

    afterAll(async () => {
        await app?.close()
        database?.close()
        removeTestDatabase(testDatabasePath)
    })

    const server = () => request(app.getHttpServer())
    const as = (id: number) => ({ Authorization: `Bearer ${sessionFor(`user_${NAMES[id]}`)}` })
    const invite = (username: string, extra: Record<string, unknown> = {}, groupId = 10) =>
        server()
            .post('/invitations/byUsername')
            .set(as(2))
            .send({ groupId, username, ...extra })
    const invitationsOf = async (accountId: number, groupId = 10) =>
        (
            await database.execute({ sql: 'SELECT id FROM Invitation WHERE toAccountId = ? AND groupId = ?', args: [accountId, groupId] })
        ).rows.map(row => Number(row['id']))

    it('refuses a member, the owner included, whatever the case of the username', async () => {
        for (const username of ['pauplays', 'PauPlays', 'olgaplays']) {
            const refused = await invite(username).expect(409)

            expect(refused.body).toMatchObject({ code: 'ALREADY_IN_GROUP' })
        }
        expect(await invitationsOf(3)).toEqual([])
    })

    it('refuses a member through the older endpoint too, and still answers 400 for an unknown account', async () => {
        const refused = await server().post('/invitations').set(as(2)).send({ groupId: 10, toAccountId: 3 }).expect(409)

        expect(refused.body).toMatchObject({ code: 'ALREADY_IN_GROUP' })
        await server().post('/invitations').set(as(2)).send({ groupId: 10, toAccountId: 999 }).expect(400)
    })

    it('refuses someone whose invitation is waiting, but not for another group', async () => {
        await invite('tessplays').expect(201)
        const refused = await invite('tessplays').expect(409)

        expect(refused.body).toMatchObject({ code: 'ALREADY_INVITED' })
        expect(await invitationsOf(5)).toHaveLength(1)
        await invite('tessplays', {}, 20).expect(201)
        const older = await server().post('/invitations').set(as(2)).send({ groupId: 10, toAccountId: 5 }).expect(409)

        expect(older.body).toMatchObject({ code: 'ALREADY_INVITED' })
    })

    it('keeps one invitation when several are sent together', async () => {
        const answers = await Promise.all([invite('umaplays'), invite('umaplays'), invite('umaplays')])

        expect(answers.map(answer => answer.status).sort()).toEqual([201, 409, 409])
        expect(await invitationsOf(6)).toHaveLength(1)
    })

    it('invites again after an invitation was declined, withdrawn or expired', async () => {
        const [declined] = await invitationsOf(5)

        await server().post(`/invitations/${declined}/reject`).set(as(5)).expect(201)
        await invite('tessplays').expect(201)
        const [withdrawn] = await invitationsOf(5)

        await server().delete(`/invitations/${withdrawn}`).set(as(2)).expect(200)
        await invite('tessplays').expect(201)
        await database.execute("UPDATE Invitation SET expiresAt = datetime('now', '-1 day') WHERE toAccountId = 5 AND groupId = 10")
        await invite('tessplays').expect(201)
    })

    it('invites again someone who left or was removed, even after joining as a suggested person', async () => {
        const person = Number(
            (
                await database.execute(
                    "INSERT INTO GroupPerson (groupId, kind, status, displayName, createdByAccountId) VALUES (10, 'placeholder', 'active', 'Umi', 2) RETURNING id",
                )
            ).rows[0]?.['id'],
        )
        const [first] = await invitationsOf(6)

        await server().delete(`/invitations/${first}`).set(as(2)).expect(200)

        for (const leave of ['/dashboard/users/2/groups/10/members/6', '/dashboard/users/6/groups/10/members']) {
            await invite('umaplays', { groupPersonId: person }).expect(201)
            const [invitation] = await invitationsOf(6)

            await server().post(`/profile/users/6/invitations/${invitation}/accept`).set(as(6)).expect(201)
            // The invitation stays as "Is this you?", but she is a member now.
            expect((await invite('umaplays').expect(409)).body).toMatchObject({ code: 'ALREADY_IN_GROUP' })
            await server()
                .delete(leave)
                .set(as(leave.includes('users/6') ? 6 : 2))
                .expect(200)
        }
        await invite('umaplays').expect(201)
    })

    it('uses up the repeated invitations left from before when one is accepted', async () => {
        const repeat = (groupPersonId: number | null) =>
            database.execute({
                sql: "INSERT INTO Invitation (groupId, fromAccountId, toAccountId, expiresAt, groupPersonId) VALUES (20, 2, 6, datetime('now', '+7 days'), ?) RETURNING id",
                args: [groupPersonId],
            })
        const accept = async (invitationId: number) =>
            server().post(`/profile/users/6/invitations/${invitationId}/accept`).set(as(6)).expect(201)
        const received = async () =>
            ((await server().get('/profile/users/6/invitations').set(as(6)).expect(200)).body as Array<{ groupId: number }>).filter(
                invitation => invitation.groupId === 20,
            )

        await repeat(null)
        const plain = await repeat(null)

        expect(await received()).toHaveLength(2)
        await accept(Number(plain.rows[0]?.['id']))
        expect(await invitationsOf(6, 20)).toEqual([])
        expect((await server().get('/groups/20/invitations').set(as(2)).expect(200)).body).toHaveLength(1) // Tess

        await server().delete('/dashboard/users/6/groups/20/members').set(as(6)).expect(200)
        const person = await database.execute(
            "INSERT INTO GroupPerson (groupId, kind, status, displayName, createdByAccountId) VALUES (20, 'placeholder', 'active', 'Umi', 2) RETURNING id",
        )

        await repeat(null)
        const suggesting = Number((await repeat(Number(person.rows[0]?.['id']))).rows[0]?.['id'])

        await accept(suggesting)
        // Only the suggestion stays, as "Is this you?", and it is no longer waiting.
        expect(await invitationsOf(6, 20)).toEqual([suggesting])
        expect(await received()).toEqual([])
    })
})
