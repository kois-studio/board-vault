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
const testDatabasePath = resolve(__dirname, 'attendance-group-people.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

// The night page sends one list at a time: accounts, or group people (with or without an account).
describe('attendance of group people (e2e)', () => {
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
        // Olga owns Fridays. Night 60 has group people only; night 61 has Olga and Paula as accounts, and Guille as a group person.
        execFileSync('sqlite3', [testDatabasePath], {
            input: `
                INSERT INTO Account (id, email, username, avatar, displayName, clerkUserId, isAdmin, isDeleted) VALUES
                    (1, 'olga@example.test', 'olgaplays', ${avatar}, 'Olga', 'user_olga', 0, 0),
                    (2, 'pau@example.test', 'pauplays', ${avatar}, 'Paula', 'user_pau', 0, 0);
                INSERT INTO UserGroup (id, name, createdBy) VALUES (10, 'Fridays', 1);
                INSERT INTO GroupMembership (accountId, groupId) VALUES (1, 10), (2, 10);
                INSERT INTO GroupPerson (id, groupId, accountId, kind, displayName, createdByAccountId) VALUES
                    (21, 10, 1, 'linked', 'Olga', 1), (22, 10, 2, 'linked', 'Paula', 1), (23, 10, NULL, 'placeholder', 'Guille', 1);
                INSERT INTO Meet (id, groupId, createdBy, meetDate, isConfirmed, status, timezone) VALUES
                    (60, 10, 1, '2026-10-09T17:00:00.000Z', 0, 'active', 'Europe/Madrid'),
                    (61, 10, 1, '2026-10-16T17:00:00.000Z', 0, 'active', 'Europe/Madrid');
                INSERT INTO MeetPersonAttendee (meetId, groupPersonId, rsvpStatus, attendanceStatus) VALUES
                    (60, 21, 'accepted', 'attended'), (60, 22, 'accepted', 'attended'), (60, 23, 'accepted', 'attended'),
                    (61, 23, 'accepted', 'attended');
                INSERT INTO MeetAttendee (meetId, accountId, rsvpStatus, attendanceStatus) VALUES
                    (61, 1, 'accepted', 'attended'), (61, 2, 'accepted', 'attended');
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
    const save = (sessionId: number, body: object) =>
        request(app.getHttpServer()).patch(`/sessions/${sessionId}/attendance`).set(as('user_olga')).send(body)
    const attendance = async (sessionId: number) => {
        const { body } = await request(app.getHttpServer()).get(`/sessions/${sessionId}`).set(as('user_olga')).expect(200)
        const accounts = body.attendeeStatuses as Array<{ accountId: number; attendanceStatus: string }>
        const people = body.participantStatuses as Array<{ groupPersonId: number; attendanceStatus: string }>

        return {
            accounts: Object.fromEntries(accounts.map(status => [status.accountId, status.attendanceStatus])),
            people: Object.fromEntries(people.map(status => [status.groupPersonId, status.attendanceStatus])),
        }
    }

    it('saves who came from the list of group people alone', async () => {
        const { body } = await save(60, { attendedPersonIds: [21, 23] }).expect(200)

        expect(body).toEqual({ sessionId: 60, attendedIds: [], attendedPersonIds: [21, 23] })
        expect((await attendance(60)).people).toEqual({ 21: 'attended', 22: 'absent', 23: 'attended' })

        await save(60, { attendedPersonIds: [] }).expect(200)
        expect((await attendance(60)).people).toEqual({ 21: 'absent', 22: 'absent', 23: 'absent' })
    })

    it('keeps the list it was not sent on a night with accounts and group people', async () => {
        await save(61, { attendedPersonIds: [] }).expect(200)
        expect(await attendance(61)).toEqual({ accounts: { 1: 'attended', 2: 'attended' }, people: { 23: 'absent' } })

        await save(61, { attendedPersonIds: [23] }).expect(200)
        await save(61, { attendedIds: [1] }).expect(200)
        expect(await attendance(61)).toEqual({ accounts: { 1: 'attended', 2: 'absent' }, people: { 23: 'attended' } })
    })

    it('refuses a request without either list, and people who were not invited', async () => {
        await save(61, {}).expect(400)
        await save(61, { attendedPersonIds: [22] }).expect(400)
        await save(61, { attendedPersonIds: ['x'] }).expect(400)
        expect(await attendance(61)).toEqual({ accounts: { 1: 'attended', 2: 'absent' }, people: { 23: 'attended' } })
    })
})
