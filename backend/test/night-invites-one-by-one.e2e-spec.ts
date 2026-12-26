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
const testDatabasePath = resolve(__dirname, 'night-invites-one-by-one.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

// Invites change one person at a time (#459), and a night with accounts and group people keeps both (#460).
describe('changing who is invited to a night (e2e)', () => {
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
                    (2, 'pau@example.test', 'pauplays', ${avatar}, 'Paula', 'user_pau', 0, 0),
                    (3, 'quim@example.test', 'quimplays', ${avatar}, 'Quim', 'user_quim', 0, 0);
                INSERT INTO UserGroup (id, name, createdBy) VALUES (10, 'Fridays', 1);
                INSERT INTO GroupMembership (accountId, groupId) VALUES (1, 10), (2, 10), (3, 10);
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

    type Night = {
        attendees: Array<number>
        participants?: Array<number>
        attendeeStatuses: Array<{ accountId: number; rsvpStatus: string; attendanceStatus: string }>
        gameVotes: Array<{ gameId: number; accountIds: Array<number> }>
    }
    type Who = 'user_olga' | 'user_pau' | 'user_quim'
    const sql = (statement: string) => execFileSync('sqlite3', [testDatabasePath, statement], { encoding: 'utf8' }).trim()
    const send = (who: Who, method: 'get' | 'patch', path: string, body?: object) =>
        request(app.getHttpServer())
            [method](`/sessions/${path}`)
            .set({ Authorization: `Bearer ${sessionFor(who)}` })
            .send(body)
    const read = async (id: number) => (await send('user_olga', 'get', String(id)).expect(200)).body as Night
    const change = (id: number, body: object, who: Who = 'user_olga') => send(who, 'patch', `${id}/invites`, body)
    const history = (id: number) => Number(sql(`SELECT COUNT(*) FROM GroupActivity WHERE meetId = ${id}`))

    it('keeps the accounts, with their answers, when a group person of a mixed night changes (#460)', async () => {
        const before = await read(61)

        expect([before.attendees, before.participants]).toEqual([[1, 2], [23]])
        sql("INSERT INTO GroupPerson (id, groupId, kind, displayName, createdByAccountId) VALUES (24, 10, 'placeholder', 'Rosa', 1)")
        const saved = (await change(61, { groupPersonId: 24, invited: true }).expect(200)).body as Night

        expect(saved.participants).toEqual([23, 24])
        expect(saved.attendeeStatuses).toEqual(before.attendeeStatuses)
        const without = (await change(61, { groupPersonId: 24, invited: false }).expect(200)).body as Night

        expect(without).toEqual(before)
    })

    it('leaves a list that was not sent as it is, for pages opened before the route for one person (#460)', async () => {
        const before = await read(63)

        const answer = await send('user_olga', 'patch', '63/attendees', { groupPersonIds: [23, 24] }).expect(200)

        expect(answer.body).toEqual({ sessionId: 63, attendeeIds: [1, 2], groupPersonIds: [23, 24] })
        expect((await read(63)).attendeeStatuses).toEqual(before.attendeeStatuses)
        await send('user_olga', 'patch', '63/attendees', { attendeeIds: [1] }).expect(200)
        expect(await read(63)).toMatchObject({ attendees: [1], participants: [23, 24] })
        await send('user_olga', 'patch', '63/attendees', {}).expect(400)
    })

    it('keeps an invitation sent meanwhile from another page (#459)', async () => {
        await Promise.all([
            change(62, { accountId: 3, invited: true }).expect(200),
            change(62, { accountId: 2, invited: false }).expect(200),
        ])

        expect((await read(62)).attendees).toEqual([1, 3])
    })

    it('invites nobody twice, by account and as their group person', async () => {
        const [entries, before] = [history(61), await read(61)]

        expect((await change(61, { groupPersonId: 22, invited: true }).expect(200)).body).toEqual(before)
        expect((await change(61, { accountId: 2, invited: true }).expect(200)).body).toEqual(before)
        expect((await change(60, { accountId: 2, invited: true }).expect(200)).body).toMatchObject({ attendees: [] })
        expect(history(61)).toBe(entries)
    })

    it('drops the votes of someone taken off, and starts again with no answer when invited back', async () => {
        sql(`INSERT INTO MeetGame (meetId, gameId, gameStatus) VALUES (61, 30, 'planned');
            INSERT INTO MeetGameVote (meetId, gameId, accountId) VALUES (61, 30, 1), (61, 30, 2)`)
        const without = (await change(61, { accountId: 2, invited: false }).expect(200)).body as Night

        expect(without.attendees).toEqual([1])
        expect(sql('SELECT accountId FROM MeetGameVote WHERE meetId = 61')).toBe('1')
        const back = (await change(61, { accountId: 2, invited: true }).expect(200)).body as Night

        expect(back.attendeeStatuses).toContainEqual({ accountId: 2, rsvpStatus: 'pending', attendanceStatus: 'unknown' })
    })

    it('keeps whoever played, and the last person, invited', async () => {
        sql(`INSERT INTO MeetGame (meetId, gameId, gameStatus) VALUES (60, 30, 'played');
            INSERT INTO MeetPersonGame (meetId, groupPersonId, gameId) VALUES (60, 23, 30)`)
        await change(60, { groupPersonId: 23, invited: false }).expect(400)
        await change(62, { accountId: 3, invited: false }).expect(200)
        await change(62, { accountId: 1, invited: false }).expect(400)

        expect((await read(60)).participants).toEqual([21, 22, 23])
        expect((await read(62)).attendees).toEqual([1])
    })

    it('refuses people outside the group, unclear requests, other callers and nights that are over', async () => {
        await change(62, { accountId: 99, invited: true }).expect(400)
        await change(62, { groupPersonId: 99, invited: true }).expect(400)
        await change(62, { invited: true }).expect(400)
        await change(62, { accountId: 2, groupPersonId: 23, invited: true }).expect(400)
        await change(61, { accountId: 3, invited: true }, 'user_pau').expect(403)
        await change(61, { accountId: 3, invited: true }, 'user_quim').expect(403)
        sql("UPDATE Meet SET status = 'completed' WHERE id = 62")
        await change(62, { accountId: 2, invited: true }).expect(400)

        expect((await read(62)).attendees).toEqual([1])
    })
})
