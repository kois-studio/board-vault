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
const testDatabasePath = resolve(__dirname, 'declined-live-night.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

// Someone who said they can't make it is not among who came to a night going on, unless they turned up.
describe('someone who declined, on a night going on (e2e)', () => {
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
        // Olga owns Fridays; Paula planned both nights. Samuel can't make either. Night 60 has accounts, night 61 has people.
        execFileSync('sqlite3', [testDatabasePath], {
            input: `
                INSERT INTO Account (id, email, username, avatar, displayName, clerkUserId, isAdmin, isDeleted) VALUES
                    (1, 'olga@example.test', 'olgaplays', ${avatar}, 'Olga', 'user_olga', 0, 0),
                    (2, 'pau@example.test', 'pauplays', ${avatar}, 'Paula', 'user_pau', 0, 0),
                    (3, 'rita@example.test', 'ritaplays', ${avatar}, 'Rita', 'user_rita', 0, 0),
                    (4, 'sam@example.test', 'samplays', ${avatar}, 'Samuel', 'user_sam', 0, 0),
                    (5, 'tess@example.test', 'tessplays', ${avatar}, 'Tess', 'user_tess', 0, 0);
                INSERT INTO UserGroup (id, name, createdBy) VALUES (10, 'Fridays', 1);
                INSERT INTO GroupMembership (accountId, groupId) VALUES (1, 10), (2, 10), (3, 10), (4, 10), (5, 10);
                INSERT INTO Game (id, imageUrl, gameAvgDuration, minPlayers, maxPlayers) VALUES (1, 'https://example.test/azul.jpg', 45, 2, 4);
                INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary) VALUES (1, 'en', 'Azul', 'azul', 1);
                INSERT INTO OwnedGame (accountId, gameId) VALUES (3, 1);
                INSERT INTO Meet (id, groupId, createdBy, meetDate, isConfirmed, status, timezone)
                    VALUES (60, 10, 2, '2026-10-09T17:00:00.000Z', 0, 'active', 'Europe/Madrid'),
                           (61, 10, 2, '2026-10-09T17:00:00.000Z', 0, 'active', 'Europe/Madrid');
                INSERT INTO MeetAttendee (meetId, accountId, rsvpStatus, attendanceStatus) VALUES
                    (60, 2, 'accepted', 'unknown'), (60, 3, 'accepted', 'unknown'), (60, 4, 'declined', 'unknown');
                INSERT INTO GroupPerson (id, groupId, accountId, kind, displayName, createdByAccountId) VALUES
                    (22, 10, 2, 'linked', 'Paula', 1), (24, 10, 4, 'linked', 'Samuel', 1);
                INSERT INTO MeetPersonAttendee (meetId, groupPersonId, rsvpStatus, attendanceStatus) VALUES
                    (61, 22, 'accepted', 'unknown'), (61, 24, 'declined', 'unknown');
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
    const recording = async (id: number) => (await server().get(`/sessions/${id}/recording`).set(as('user_pau')).expect(200)).body
    const save = async (id: number, clerkUserId: string, change: object) => {
        const { revision, games, sessionDate, timezone, groupId, attendeeIds, groupPersonIds } = await recording(id)

        return server()
            .put(`/sessions/${id}/recording`)
            .set(as(clerkUserId))
            .send({ revision, games, sessionDate, timezone, groupId, attendeeIds, groupPersonIds, ...change })
    }
    const details = async (id: number) => (await server().get(`/sessions/${id}`).set(as('user_pau')).expect(200)).body

    it('leaves them out of who came, and saving keeps their invitation and answer', async () => {
        expect((await recording(60)).attendeeIds).toEqual([2, 3])
        expect((await save(60, 'user_pau', { games: [{ gameId: 1, participantIds: [2, 3] }] })).status).toBe(200)

        expect((await details(60)).attendeeStatuses).toEqual([
            { accountId: 2, rsvpStatus: 'accepted', attendanceStatus: 'attended' },
            { accountId: 3, rsvpStatus: 'accepted', attendanceStatus: 'attended' },
            { accountId: 4, rsvpStatus: 'declined', attendanceStatus: 'unknown' },
        ])
    })

    it('lets a player record that they came after all, and take it back', async () => {
        expect((await save(60, 'user_rita', { attendeeIds: [2, 3, 4] })).status).toBe(200)
        expect((await recording(60)).attendeeIds).toEqual([2, 3, 4])
        expect((await details(60)).attendeeStatuses).toContainEqual({ accountId: 4, rsvpStatus: 'declined', attendanceStatus: 'attended' })

        expect((await save(60, 'user_rita', { attendeeIds: [2, 3] })).status).toBe(200)
        expect((await recording(60)).attendeeIds).toEqual([2, 3])
        expect((await details(60)).attendeeStatuses).toContainEqual({ accountId: 4, rsvpStatus: 'declined', attendanceStatus: 'absent' })
    })

    it('still keeps the invitations with the organizer', async () => {
        expect((await save(60, 'user_rita', { attendeeIds: [2, 3, 5] })).status).toBe(403)
        expect((await save(60, 'user_rita', { attendeeIds: [3], games: [{ gameId: 1, participantIds: [3] }] })).status).toBe(403)
    })

    it('tells the form who declined, so that they stay the same invited account', async () => {
        expect((await recording(60)).declinedAttendeeIds).toEqual([4])
    })

    it('refuses a form opened before an answer changed as stale, not as a change of invitations', async () => {
        const { revision } = await recording(60)

        await server().patch('/sessions/60/rsvp').set(as('user_sam')).send({ rsvpStatus: 'accepted' }).expect(200)
        expect((await save(60, 'user_rita', { revision, attendeeIds: [2, 3] })).status).toBe(409)
        await server().patch('/sessions/60/rsvp').set(as('user_sam')).send({ rsvpStatus: 'declined' }).expect(200)
    })

    it('no longer counts as there whoever declines after the night was started, unless they played', async () => {
        const attendanceOf = async (id: number) =>
            ((await details(60)).attendeeStatuses as Array<{ accountId: number; attendanceStatus: string }>).find(
                status => status.accountId === id,
            )?.attendanceStatus
        const answer = (clerkUserId: string, rsvpStatus: string) =>
            server().patch('/sessions/60/rsvp').set(as(clerkUserId)).send({ rsvpStatus }).expect(200)

        // Rita played in the first test; Samuel was only marked as there.
        await server()
            .patch('/sessions/60/attendance')
            .set(as('user_pau'))
            .send({ attendedIds: [2, 3, 4] })
            .expect(200)
        await answer('user_sam', 'declined')
        await answer('user_rita', 'declined')
        expect(await attendanceOf(4)).toBe('unknown')
        expect(await attendanceOf(3)).toBe('attended')
        expect((await recording(60)).attendeeIds).toEqual([2, 3])
        await answer('user_rita', 'accepted')
    })

    it('does the same for people of the group', async () => {
        expect((await recording(61)).groupPersonIds).toEqual([22])
        expect((await save(61, 'user_pau', { games: [{ gameId: 1, participantPersonIds: [22] }] })).status).toBe(200)
        expect((await details(61)).participantStatuses).toEqual([
            { groupPersonId: 22, rsvpStatus: 'accepted', attendanceStatus: 'attended' },
            { groupPersonId: 24, rsvpStatus: 'declined', attendanceStatus: 'unknown' },
        ])
    })

    it('includes them once marked as there', async () => {
        await server()
            .patch('/sessions/60/attendance')
            .set(as('user_pau'))
            .send({ attendedIds: [2, 3, 4] })
            .expect(200)
        expect((await recording(60)).attendeeIds).toEqual([2, 3, 4])
    })
})
