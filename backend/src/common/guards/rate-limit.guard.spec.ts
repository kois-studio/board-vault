import { createHash } from 'node:crypto'

import { ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'

import { CacheService } from '../../modules/common/cache/cache.service.js'

import { forgetOverLimitCallers, RATE_LIMIT_METADATA, RateLimit, RateLimitGuard } from './rate-limit.guard.js'

describe('RateLimitGuard', () => {
    afterEach(() => forgetOverLimitCallers())

    const createContext = (request: object = { ip: '127.0.0.1', route: { path: '/invitations/byUsername' } }): ExecutionContext =>
        ({
            getHandler: vi.fn(),
            getClass: vi.fn(),
            switchToHttp: () => ({
                getRequest: () => request,
            }),
        }) as unknown as ExecutionContext

    it('allows requests while Redis is unavailable in local disabled mode', async () => {
        const cacheService = { increment: vi.fn().mockResolvedValue(null) }
        const reflector = { getAllAndOverride: vi.fn().mockReturnValue({ limit: 2, windowSeconds: 60 }) }
        const guard = new RateLimitGuard(cacheService as unknown as CacheService, reflector as unknown as Reflector)

        await expect(guard.canActivate(createContext())).resolves.toBe(true)
    })

    it('rejects requests above the configured limit', async () => {
        const cacheService = { increment: vi.fn().mockResolvedValue(3) }
        const reflector = { getAllAndOverride: vi.fn().mockReturnValue({ limit: 2, windowSeconds: 60 }) }
        const guard = new RateLimitGuard(cacheService as unknown as CacheService, reflector as unknown as Reflector)

        await expect(guard.canActivate(createContext())).rejects.toThrow('Too many requests')
    })

    it('shares one budget per signed-in account regardless of client address', async () => {
        const cacheService = { increment: vi.fn().mockResolvedValue(1) }
        const reflector = { getAllAndOverride: vi.fn().mockReturnValue({ limit: 2, windowSeconds: 60 }) }
        const guard = new RateLimitGuard(cacheService as unknown as CacheService, reflector as unknown as Reflector)
        const route = { path: '/invitations/byUsername' }

        await guard.canActivate(createContext({ ip: '10.0.0.1', user: { userId: 7 }, route }))
        await guard.canActivate(createContext({ ip: '10.0.0.2', user: { userId: 7 }, route }))
        await guard.canActivate(createContext({ ip: '10.0.0.1', user: { userId: 8 }, route }))

        const keys = cacheService.increment.mock.calls.map(([key]) => key)

        expect(keys[0]).toBe(keys[1])
        expect(keys[2]).not.toBe(keys[0])
    })

    it('keys anonymous callers by client address', async () => {
        const cacheService = { increment: vi.fn().mockResolvedValue(1) }
        const reflector = { getAllAndOverride: vi.fn().mockReturnValue({ limit: 2, windowSeconds: 60 }) }
        const guard = new RateLimitGuard(cacheService as unknown as CacheService, reflector as unknown as Reflector)
        const route = { path: '/public' }

        await guard.canActivate(createContext({ ip: '10.0.0.1', route }))
        await guard.canActivate(createContext({ ip: '10.0.0.2', route }))

        const keys = cacheService.increment.mock.calls.map(([key]) => key)

        expect(keys[0]).not.toBe(keys[1])
    })

    describe('with RATE_LIMIT_KEY_SECRET (#321)', () => {
        const saved = process.env.RATE_LIMIT_KEY_SECRET
        const route = { path: '/problems' }

        afterEach(() => {
            if (saved === undefined) {
                delete process.env.RATE_LIMIT_KEY_SECRET
            } else {
                process.env.RATE_LIMIT_KEY_SECRET = saved
            }
            vi.useRealTimers()
        })

        const keyFor = async (request: object): Promise<string> => {
            const cacheService = { increment: vi.fn().mockResolvedValue(1) }
            const reflector = { getAllAndOverride: vi.fn().mockReturnValue({ limit: 2, windowSeconds: 60 }) }
            const guard = new RateLimitGuard(cacheService as unknown as CacheService, reflector as unknown as Reflector)

            await guard.canActivate(createContext(request))

            // One count per request: its key is the first argument.
            expect(cacheService.increment).toHaveBeenCalledTimes(1)
            return cacheService.increment.mock.calls[0]?.[0] as string
        }

        it('stores a key that the endpoint, caller and window alone do not give away', async () => {
            vi.useFakeTimers({ now: 1_800_000_000_000 })
            process.env.RATE_LIMIT_KEY_SECRET = 'secret-a'
            const bucket = Math.floor(Date.now() / 1000 / 60)
            const plain = createHash('sha256').update(`/problems:ip:203.0.113.7:${bucket}`).digest('hex')

            const key = await keyFor({ ip: '203.0.113.7', route })

            expect(key).toMatch(/^rate-limit:[0-9a-f]{64}$/)
            expect(key).not.toContain(plain)
            expect(key).not.toContain('203.0.113.7')
        })

        it('keeps one counter per caller and window, and a new secret starts new counters', async () => {
            vi.useFakeTimers({ now: 1_800_000_000_000 })
            process.env.RATE_LIMIT_KEY_SECRET = 'secret-a'
            const first = await keyFor({ ip: '203.0.113.7', route })
            const again = await keyFor({ ip: '203.0.113.7', route })

            process.env.RATE_LIMIT_KEY_SECRET = 'secret-b'
            const rotated = await keyFor({ ip: '203.0.113.7', route })

            expect(again).toBe(first)
            expect(rotated).not.toBe(first)
        })
    })

    describe('shared buckets, Retry-After and the memory of over-limit callers (#384)', () => {
        const now = 1_800_000_000_000
        const contextWith = (request: object, response = { setHeader: vi.fn() }) =>
            ({
                getHandler: vi.fn(),
                getClass: vi.fn(),
                switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
            }) as unknown as ExecutionContext

        afterEach(() => vi.useRealTimers())

        it('gives routes with the same bucket one counter, and routes without one their own', async () => {
            const cacheService = { increment: vi.fn().mockResolvedValue(1) }
            const shared = { getAllAndOverride: vi.fn().mockReturnValue({ limit: 5, windowSeconds: 60, bucket: 'sessions:create' }) }
            const own = { getAllAndOverride: vi.fn().mockReturnValue({ limit: 5, windowSeconds: 60 }) }
            const user = { userId: 7 }

            await new RateLimitGuard(cacheService as never, shared as never).canActivate(
                contextWith({ user, route: { path: '/sessions' } }),
            )
            await new RateLimitGuard(cacheService as never, shared as never).canActivate(
                contextWith({ user, route: { path: '/sessions/live' } }),
            )
            await new RateLimitGuard(cacheService as never, own as never).canActivate(contextWith({ user, route: { path: '/sessions' } }))
            await new RateLimitGuard(cacheService as never, own as never).canActivate(
                contextWith({ user, route: { path: '/sessions/live' } }),
            )

            const keys = cacheService.increment.mock.calls.map(([key]) => key)

            expect(keys[0]).toBe(keys[1])
            expect(new Set(keys).size).toBe(3)
        })

        it('says in Retry-After when the window ends', async () => {
            vi.useFakeTimers({ now: now + 15_000 })
            const response = { setHeader: vi.fn() }
            const cacheService = { increment: vi.fn().mockResolvedValue(3) }
            const reflector = { getAllAndOverride: vi.fn().mockReturnValue({ limit: 2, windowSeconds: 60 }) }
            const guard = new RateLimitGuard(cacheService as never, reflector as never)

            // 1_800_000_000 s is a multiple of 60, so 15 s into the window leaves 45.
            await expect(
                guard.canActivate(contextWith({ user: { userId: 7 }, route: { path: '/groups' } }, response)),
            ).rejects.toMatchObject({
                status: 429,
            })
            expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '45')
        })

        it('turns an over-limit caller away without Redis until the window ends, then counts again', async () => {
            vi.useFakeTimers({ now })
            const cacheService = { increment: vi.fn().mockResolvedValue(3) }
            const reflector = { getAllAndOverride: vi.fn().mockReturnValue({ limit: 2, windowSeconds: 60 }) }
            const guard = new RateLimitGuard(cacheService as never, reflector as never)
            const request = { user: { userId: 7 }, route: { path: '/groups' } }

            await expect(guard.canActivate(contextWith(request))).rejects.toMatchObject({ status: 429 })
            await expect(guard.canActivate(contextWith(request))).rejects.toMatchObject({ status: 429 })
            expect(cacheService.increment).toHaveBeenCalledTimes(1)

            // Another caller is still counted.
            cacheService.increment.mockResolvedValue(1)
            await expect(guard.canActivate(contextWith({ ...request, user: { userId: 8 } }))).resolves.toBe(true)
            expect(cacheService.increment).toHaveBeenCalledTimes(2)

            vi.setSystemTime(now + 60_000)
            await expect(guard.canActivate(contextWith(request))).resolves.toBe(true)
            expect(cacheService.increment).toHaveBeenCalledTimes(3)
        })

        it('reads the same budget from both forms of @RateLimit', () => {
            class Routes {
                @RateLimit(30, 3600)
                byNumbers() {}

                @RateLimit({ limit: 30, windowSeconds: 3600, bucket: 'groups:create' })
                byOptions() {}
            }

            expect(Reflect.getMetadata(RATE_LIMIT_METADATA, Routes.prototype.byNumbers)).toEqual({ limit: 30, windowSeconds: 3600 })
            expect(Reflect.getMetadata(RATE_LIMIT_METADATA, Routes.prototype.byOptions)).toEqual({
                limit: 30,
                windowSeconds: 3600,
                bucket: 'groups:create',
            })
        })
    })
})
