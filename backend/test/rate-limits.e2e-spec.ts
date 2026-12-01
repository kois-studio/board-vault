import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

import { INestApplication } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import request from 'supertest'

import { AppModule } from './../src/app.module.js'
import { forgetOverLimitCallers, rateLimitKey } from './../src/common/guards/rate-limit.guard.js'
import { HOUR, RATE_LIMITS, WRITE_CEILINGS } from './../src/common/guards/rate-limits.js'
import { ceilingScope } from './../src/common/guards/write-ceiling.guard.js'
import { ApiErrorFilter } from './../src/common/http/api-error.filter.js'
import { ClerkTokenVerifier } from './../src/modules/common/auth/clerk-token-verifier.js'
import { CacheService } from './../src/modules/common/cache/cache.service.js'
import { FakeClerkTokenVerifier, sessionFor } from './fake-clerk-token-verifier.js'
import { removeTestDatabase } from './remove-test-database.js'

const repositoryRoot = resolve(__dirname, '../..')
const testDatabasePath = resolve(__dirname, 'rate-limits.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

/** Counts as Redis does (`INCR`), so the limits are on; nothing is cached for reads. */
class CountingCache {
    readonly counts = new Map<string, number>()

    isEnabled = () => true
    checkHealth = async () => 'up' as const
    get = async () => null
    set = async () => undefined
    deleteOne = async () => true
    deleteCachedData = async () => true
    deleteAll = async () => true
    keys = async () => ({ keys: [...this.counts.keys()] })
    increment = async (key: string) => {
        const count = (this.counts.get(key) ?? 0) + 1

        this.counts.set(key, count)
        return count
    }
}

/**
 * #384: the per-account budgets and the write ceiling, through the API with a counter that behaves like Redis.
 * A budget is filled either by real requests or by setting its counter, as another instance would have.
 */
describe('rate limits on writes (e2e)', () => {
    let app: INestApplication
    const cache = new CountingCache()
    const asAna = { Authorization: `Bearer ${sessionFor('user_ana')}` }
    const asBea = { Authorization: `Bearer ${sessionFor('user_bea')}` }
    const asAda = { Authorization: `Bearer ${sessionFor('user_ada')}` }
    const ceilingKeys = () =>
        [...cache.counts.keys()].filter(key =>
            WRITE_CEILINGS.some(ceiling => key === rateLimitKey(ceilingScope(ceiling.windowSeconds), 'account:2', ceiling.windowSeconds)),
        )
    const server = () => request(app.getHttpServer())
    const fill = (scope: string, caller: string, budget: { limit: number; windowSeconds: number }) =>
        cache.counts.set(rateLimitKey(scope, caller, budget.windowSeconds), budget.limit)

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
                    (2, 'ana@example.test', 'anaplays', ${avatar}, 'Ana', 'user_ana', 0, 0),
                    (3, 'bea@example.test', 'beaplays', ${avatar}, 'Bea', 'user_bea', 0, 0),
                    (4, 'ada@example.test', 'adaplays', ${avatar}, 'Ada', 'user_ada', 1, 0);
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
            .overrideProvider(CacheService)
            .useValue(cache)
            .compile()

        app = moduleFixture.createNestApplication()
        // As main.ts does, so a 429 has the body the frontend reads.
        app.useGlobalFilters(new ApiErrorFilter())
        await app.init()
    })

    beforeEach(() => {
        cache.counts.clear()
        forgetOverLimitCallers()
    })

    afterAll(async () => {
        await app?.close()
        removeTestDatabase(testDatabasePath)
    })

    const expectSlowDown = (response: request.Response) => {
        expect(response.status).toBe(429)
        expect(response.body).toMatchObject({ statusCode: 429, code: 'TOO_MANY_REQUESTS' })
        expect(Number(response.headers['retry-after'])).toBeGreaterThan(0)
    }

    it('lets an account create 30 groups a day, by either route, and then answers 429', async () => {
        const { limit } = RATE_LIMITS.createGroup

        for (let index = 1; index <= limit; index++) {
            const route = index % 2 === 0 ? '/dashboard/users/2/groups/create/Club%20' + index : '/groups'

            await server()
                .post(route)
                .set(asAna)
                .send(index % 2 === 0 ? {} : { name: `Club ${index}` })
                .expect(201)
        }

        expectSlowDown(await server().post('/groups').set(asAna).send({ name: 'One too many' }))
        expectSlowDown(await server().post('/dashboard/users/2/groups/create/Legacy').set(asAna))

        // The refused requests created nothing.
        const groups = execFileSync('sqlite3', ['-readonly', testDatabasePath, 'SELECT COUNT(*) FROM UserGroup WHERE createdBy = 2'], {
            encoding: 'utf8',
        })

        expect(Number(groups.trim())).toBe(limit)

        // Another account has its own budget.
        await server().post('/groups').set(asBea).send({ name: "Bea's club" }).expect(201)
    })

    it('makes the three ways to create a night spend one budget, before the body is even read', async () => {
        fill(RATE_LIMITS.createSession.bucket, 'account:2', RATE_LIMITS.createSession)

        expectSlowDown(await server().post('/sessions').set(asAna).send({}))
        expectSlowDown(await server().post('/sessions/live').set(asAna).send({}))
        expectSlowDown(await server().post('/sessions/scheduled').set(asAna).send({}))

        // Bea is still checked as usual: an empty body is a validation error, not a 429.
        await server().post('/sessions/scheduled').set(asBea).send({}).expect(400)
    })

    it('shares one budget between every change to a night, including the older routes', async () => {
        fill(RATE_LIMITS.editSession.bucket, 'account:2', RATE_LIMITS.editSession)

        expectSlowDown(await server().patch('/sessions/1/rsvp').set(asAna).send({}))
        expectSlowDown(await server().put('/sessions/1/votes/1').set(asAna))
        expectSlowDown(await server().post('/meetAttendees/1/3').set(asAna))

        // Reading a night is not a change.
        expect((await server().get('/sessions/1').set(asAna)).status).not.toBe(429)
    })

    it('limits catalogue browsing per account', async () => {
        fill(RATE_LIMITS.browseCatalogue.bucket, 'account:2', RATE_LIMITS.browseCatalogue)

        expectSlowDown(await server().get('/collection/users/2/browse/games?search=cat').set(asAna))
        await server().get('/collection/users/3/browse/games?search=cat').set(asBea).expect(200)
    })

    it('stops every write past the hourly ceiling, even on a route with no budget of its own', async () => {
        const [hour] = WRITE_CEILINGS

        expect(hour.windowSeconds).toBe(HOUR)
        fill(ceilingScope(hour.windowSeconds), 'account:2', hour)

        expectSlowDown(await server().put('/users/2').set(asAna).send({ displayName: 'Ana' }))
        expectSlowDown(await server().delete('/notifications/1').set(asAna))

        // Reads, page views and other accounts carry on.
        await server().get('/profile/users/2').set(asAna).expect(200)
        await server().post('/navigation').set(asAna).send({ page: '/home' }).expect(204)
        expect((await server().delete('/notifications/1').set(asBea)).status).not.toBe(429)
    })

    it('stops every write past the daily ceiling too', async () => {
        const daily = WRITE_CEILINGS[1]

        fill(ceilingScope(daily.windowSeconds), 'account:2', daily)

        expectSlowDown(await server().put('/profile/home').set(asAna).send({ sections: [] }))
    })

    it('counts each write once against each ceiling and once against its own budget', async () => {
        await server().post('/play/recommendations/feedback').set(asAna).send({})

        const expected = [
            rateLimitKey(ceilingScope(HOUR), 'account:2', HOUR),
            rateLimitKey(ceilingScope(WRITE_CEILINGS[1].windowSeconds), 'account:2', WRITE_CEILINGS[1].windowSeconds),
            rateLimitKey(RATE_LIMITS.recommendationFeedback.bucket, 'account:2', RATE_LIMITS.recommendationFeedback.windowSeconds),
        ]

        expect([...cache.counts.entries()].sort()).toEqual(expected.map(key => [key, 1]).sort())
    })

    it('counts neither reads nor anonymous requests', async () => {
        await server().get('/profile/users/2').set(asAna).expect(200)
        await server().post('/groups').send({ name: 'Nobody' }).expect(401)

        expect(cache.counts.size).toBe(0)
    })

    it('counts the three ways to create a night in one counter, even when the body is refused', async () => {
        await server().post('/sessions').set(asAna).send({}).expect(400)
        await server().post('/sessions/live').set(asAna).send({}).expect(400)
        await server().post('/sessions/scheduled').set(asAna).send({}).expect(400)

        const { bucket, windowSeconds } = RATE_LIMITS.createSession

        expect(cache.counts.get(rateLimitKey(bucket, 'account:2', windowSeconds))).toBe(3)
    })

    it('keeps page views and the What to play reads out of the write ceiling', async () => {
        await server().post('/navigation').set(asAna).send({ page: '/home' }).expect(204)
        await server().post('/play/recommendations').set(asAna).send({})
        await server().post('/play/recommendations/participants').set(asAna).send({})

        expect(ceilingKeys()).toEqual([])
        expect(cache.counts.get(rateLimitKey(RATE_LIMITS.recommendations.bucket, 'account:2', HOUR))).toBe(2)
    })

    it('leaves administration out of the write ceiling', async () => {
        for (const ceiling of WRITE_CEILINGS) fill(ceilingScope(ceiling.windowSeconds), 'account:4', ceiling)

        await server().delete('/cache/delete/nothing-here').set(asAda).expect(200)
        // The same admin is still capped on everyday writes.
        expectSlowDown(await server().put('/profile/home').set(asAda).send({ sections: [] }))
    })

    it('stops counting a caller already over a budget until the window ends', async () => {
        fill(RATE_LIMITS.browseCatalogue.bucket, 'account:2', RATE_LIMITS.browseCatalogue)
        const key = rateLimitKey(RATE_LIMITS.browseCatalogue.bucket, 'account:2', HOUR)

        expectSlowDown(await server().get('/collection/users/2/browse/games?search=cat').set(asAna))
        expectSlowDown(await server().get('/collection/users/2/browse/games?search=dog').set(asAna))

        // The first refusal counted once; the second never reached the counter.
        expect(cache.counts.get(key)).toBe(RATE_LIMITS.browseCatalogue.limit + 1)
    })
})
