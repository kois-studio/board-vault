import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { RequestMethod, type Type } from '@nestjs/common'
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants'

import { AdminGuard } from './admin.guard.js'
import { RATE_LIMIT_METADATA, RateLimitGuard, type RateLimitOptions } from './rate-limit.guard.js'
import { RATE_LIMITS } from './rate-limits.js'
import { NO_WRITE_CEILING_METADATA } from './write-ceiling.guard.js'

/**
 * Every signed-in write has a decision (#384): a budget of its own (`@RateLimit` with `RateLimitGuard`), or a line
 * below saying why the write ceiling is enough. A new route fails this test until it has one; docs/api.md
 * ("Rate limits") explains the rules. Administration routes (`AdminGuard`) are out of scope.
 */
const WITHOUT_OWN_LIMIT: Record<string, string> = {
    'PUT /groups/:groupId': "The owner renames their own group: one row, and nobody's told.",
    'DELETE /groups/:groupId': 'The owner, once per group, and creating groups is limited.',
    'DELETE /dashboard/users/:userId/groups/:groupId': 'The same deletion as DELETE /groups/:groupId.',
    'DELETE /invitations/:invitationId': 'Removes an invitation, and sending them is limited.',
    'POST /invitations/:invitationId/reject': 'Removes an invitation sent to the caller, and sending them is limited.',
    'PUT /notifications/:notificationId': "Marks one of the caller's notifications read: one row.",
    'DELETE /notifications/:notificationId': "Deletes one of the caller's notifications.",
    'PUT /settings/privacy': "The caller's own setting, one row each.",
    'PUT /users/:userId': "The caller's own profile: one row.",
    'DELETE /auth/account': 'Once per account.',
    'PATCH /collection/users/:userId/games/:gameId/edition': 'Rewrites a field of a shelf row; adding to the shelf is limited.',
    'PATCH /collection/users/:userId/games/:gameId/ownership': 'Rewrites a field of a shelf row; adding to the shelf is limited.',
    'PUT /collection/users/:userId/games/:gameId/wishlist': 'One row per catalogue game at most, and nobody else is told.',
    'PUT /profile/home': "The caller's own Home layout, rewritten whole (at most 100 entries).",
    'POST /webhooks/clerk': 'Public, but only Clerk can sign it; anything else is rejected before it is read.',
}

/** Reads that cost enough to need a budget of their own. */
const LIMITED_READS = ['GET /collection/users/:userId/browse/games']

type Route = { name: string; method: string; handler: object; controller: object }

const modulesDirectory = resolve(__dirname, '../../modules')
const controllerFiles = (directory: string): Array<string> =>
    readdirSync(directory, { withFileTypes: true }).flatMap(entry =>
        entry.isDirectory()
            ? controllerFiles(join(directory, entry.name))
            : entry.name.endsWith('.controller.ts')
              ? [join(directory, entry.name)]
              : [],
    )

const joinPath = (...parts: Array<string>) => `/${parts.join('/')}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1')

const routesOf = (controller: Type<unknown>): Array<Route> => {
    const base = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '')

    return Object.getOwnPropertyNames(controller.prototype).flatMap(key => {
        const handler = controller.prototype[key]
        const method = typeof handler === 'function' ? Reflect.getMetadata(METHOD_METADATA, handler) : undefined

        if (method === undefined) return []

        const paths = [Reflect.getMetadata(PATH_METADATA, handler) ?? ''].flat() as Array<string>

        return paths.map(path => ({
            name: `${RequestMethod[method as RequestMethod]} ${joinPath(base, path)}`,
            method: RequestMethod[method as RequestMethod],
            handler,
            controller,
        }))
    })
}

const guardsOf = (route: Route): Array<unknown> => [
    ...((Reflect.getMetadata(GUARDS_METADATA, route.controller) as Array<unknown> | undefined) ?? []),
    ...((Reflect.getMetadata(GUARDS_METADATA, route.handler) as Array<unknown> | undefined) ?? []),
]
const budgetOf = (route: Route): RateLimitOptions | undefined =>
    Reflect.getMetadata(RATE_LIMIT_METADATA, route.handler) ?? Reflect.getMetadata(RATE_LIMIT_METADATA, route.controller)

describe('rate-limited routes (#384)', () => {
    let routes: Array<Route>

    beforeAll(async () => {
        const modules = await Promise.all(controllerFiles(modulesDirectory).map(file => import(file)))

        routes = modules
            .flatMap(module => Object.values(module))
            .filter((value): value is Type<unknown> => typeof value === 'function' && Reflect.hasMetadata(PATH_METADATA, value))
            .flatMap(routesOf)
    })

    const isAdmin = (route: Route) => guardsOf(route).includes(AdminGuard)
    const isLimited = (route: Route) => guardsOf(route).includes(RateLimitGuard) && budgetOf(route) !== undefined
    const writes = () => routes.filter(route => route.method !== 'GET' && route.method !== 'HEAD' && !isAdmin(route))

    it('finds the controllers', () => {
        expect(writes().length).toBeGreaterThan(60)
        expect(routes.map(route => route.name)).toContain('POST /sessions/live')
    })

    it('gives every signed-in write a budget of its own or a reason to go without one', () => {
        const undecided = writes()
            .filter(route => !isLimited(route) && WITHOUT_OWN_LIMIT[route.name] === undefined)
            .map(route => route.name)

        expect(undecided).toEqual([])
    })

    it('lists no route that is gone or now limited', () => {
        const names = new Set(writes().map(route => route.name))
        const stale = Object.keys(WITHOUT_OWN_LIMIT).filter(name => !names.has(name))
        const limitedAnyway = writes()
            .filter(route => WITHOUT_OWN_LIMIT[route.name] !== undefined && isLimited(route))
            .map(route => route.name)

        expect(stale).toEqual([])
        expect(limitedAnyway).toEqual([])
    })

    it('limits the costly reads', () => {
        const unlimited = LIMITED_READS.filter(name => {
            const route = routes.find(candidate => candidate.name === name)

            return route === undefined || !isLimited(route)
        })

        expect(unlimited).toEqual([])
    })

    it('never sets a budget without the guard that spends it', () => {
        const unguarded = routes
            .filter(route => budgetOf(route) !== undefined && !guardsOf(route).includes(RateLimitGuard))
            .map(route => route.name)

        expect(unguarded).toEqual([])
    })

    it('uses every shared budget, each with its own numbers', () => {
        const used = new Set(routes.flatMap(route => budgetOf(route)?.bucket ?? []))

        for (const budget of Object.values(RATE_LIMITS)) expect(used).toContain(budget.bucket)

        for (const route of routes) {
            const budget = budgetOf(route)

            if (budget?.bucket === undefined) continue

            const named = Object.values(RATE_LIMITS).find(candidate => candidate.bucket === budget.bucket)

            expect({ route: route.name, ...budget }).toEqual({ route: route.name, ...named })
        }
    })

    it.each([
        ['POST /groups', 'POST /dashboard/users/:userId/groups/create/:groupName'],
        ['POST /sessions', 'POST /sessions/live', 'POST /sessions/scheduled'],
        ['POST /play/recommendations', 'POST /play/recommendations/participants'],
        ['POST /memberships', 'DELETE /memberships/:accountId/:groupId', 'POST /profile/users/:userId/invitations/:invitationId/accept'],
    ])('makes %s and the routes like it spend one budget', (...names) => {
        const buckets = names.map(name => {
            const route = routes.find(candidate => candidate.name === name)

            return route === undefined ? `missing ${name}` : budgetOf(route)?.bucket
        })

        expect(buckets[0]).toEqual(expect.any(String))
        expect(new Set(buckets).size).toBe(1)
    })

    it('keeps page views and the reads sent as POST out of the write ceiling, and nothing else', () => {
        const exempt = routes.filter(route => Reflect.getMetadata(NO_WRITE_CEILING_METADATA, route.handler)).map(route => route.name)

        expect(exempt.sort()).toEqual(['POST /navigation', 'POST /play/recommendations', 'POST /play/recommendations/participants'])
    })
})
