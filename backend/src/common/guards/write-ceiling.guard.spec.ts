import { ExecutionContext, UseGuards } from '@nestjs/common'
import { Reflector } from '@nestjs/core'

import { CacheService } from '../../modules/common/cache/cache.service.js'

import { AdminGuard } from './admin.guard.js'
import { forgetOverLimitCallers } from './rate-limit.guard.js'
import { WRITE_CEILINGS } from './rate-limits.js'
import { NoWriteCeiling, WriteCeilingGuard } from './write-ceiling.guard.js'

class Routes {
    change() {}

    @NoWriteCeiling()
    pageView() {}

    @UseGuards(AdminGuard)
    administer() {}
}

@UseGuards(AdminGuard)
class AdminRoutes {
    change() {}
}

describe('WriteCeilingGuard (#384)', () => {
    const now = 1_800_000_000_000
    let cacheService: { isEnabled: ReturnType<typeof vi.fn>; increment: ReturnType<typeof vi.fn> }
    let response: { setHeader: ReturnType<typeof vi.fn> }

    const guard = () => new WriteCeilingGuard(cacheService as unknown as CacheService, new Reflector())
    const contextFor = (request: object, handler: () => void = Routes.prototype.change, controller: object = Routes): ExecutionContext =>
        ({
            getType: () => 'http',
            getHandler: () => handler,
            getClass: () => controller,
            switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
        }) as unknown as ExecutionContext

    beforeEach(() => {
        vi.useFakeTimers({ now })
        cacheService = { isEnabled: vi.fn().mockReturnValue(true), increment: vi.fn().mockResolvedValue(1) }
        response = { setHeader: vi.fn() }
    })

    afterEach(() => {
        forgetOverLimitCallers()
        vi.useRealTimers()
    })

    it('counts a signed-in write once per window: an hour and a day', async () => {
        await expect(guard().canActivate(contextFor({ method: 'POST', user: { userId: 7 } }))).resolves.toBe(true)

        expect(cacheService.increment).toHaveBeenCalledTimes(WRITE_CEILINGS.length)
        expect(cacheService.increment.mock.calls.map(([, ttl]) => ttl)).toEqual(WRITE_CEILINGS.map(ceiling => ceiling.windowSeconds))
        expect(new Set(cacheService.increment.mock.calls.map(([key]) => key)).size).toBe(WRITE_CEILINGS.length)
    })

    it('shares one counter between routes and methods for the same account, and not between accounts', async () => {
        await guard().canActivate(contextFor({ method: 'POST', user: { userId: 7 } }))
        await guard().canActivate(contextFor({ method: 'DELETE', user: { userId: 7 } }))
        await guard().canActivate(contextFor({ method: 'PATCH', user: { userId: 8 } }))

        const hourKeys = cacheService.increment.mock.calls.filter(([, ttl]) => ttl === 3600).map(([key]) => key)

        expect(hourKeys[0]).toBe(hourKeys[1])
        expect(hourKeys[2]).not.toBe(hourKeys[0])
    })

    it.each([
        ['a read', { method: 'GET', user: { userId: 7 } }],
        ['an anonymous write', { method: 'POST' }],
        ['a write from a signed-in caller with no account yet', { method: 'POST', user: {} }],
    ])('leaves %s alone', async (_case, request) => {
        await expect(guard().canActivate(contextFor(request))).resolves.toBe(true)
        expect(cacheService.increment).not.toHaveBeenCalled()
    })

    it('leaves page views and administration routes alone', async () => {
        const request = { method: 'POST', user: { userId: 7 } }

        await guard().canActivate(contextFor(request, Routes.prototype.pageView))
        await guard().canActivate(contextFor(request, Routes.prototype.administer))
        await guard().canActivate(contextFor(request, AdminRoutes.prototype.change, AdminRoutes))

        expect(cacheService.increment).not.toHaveBeenCalled()
    })

    it('spends no Redis command and lets every write through without Redis', async () => {
        cacheService.isEnabled.mockReturnValue(false)

        await expect(guard().canActivate(contextFor({ method: 'POST', user: { userId: 7 } }))).resolves.toBe(true)
        expect(cacheService.increment).not.toHaveBeenCalled()
    })

    it('fails open when Redis does not answer', async () => {
        cacheService.increment.mockResolvedValue(null)

        await expect(guard().canActivate(contextFor({ method: 'POST', user: { userId: 7 } }))).resolves.toBe(true)
    })

    it('answers 429 with Retry-After once the hourly ceiling is passed', async () => {
        const [hour] = WRITE_CEILINGS

        cacheService.increment.mockImplementation(async (_key: string, ttl: number) => (ttl === hour.windowSeconds ? hour.limit + 1 : 1))

        await expect(guard().canActivate(contextFor({ method: 'PUT', user: { userId: 7 } }))).rejects.toMatchObject({ status: 429 })
        // 1_800_000_000 s is a whole number of hours, so the hour has all of its 3600 s left.
        expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '3600')
    })

    it('waits for the end of the day when the daily ceiling is passed', async () => {
        const daily = WRITE_CEILINGS[1]

        cacheService.increment.mockImplementation(async (_key: string, ttl: number) => (ttl === daily.windowSeconds ? daily.limit + 1 : 1))

        await expect(guard().canActivate(contextFor({ method: 'PUT', user: { userId: 7 } }))).rejects.toMatchObject({ status: 429 })
        const retryAfter = Number(response.setHeader.mock.calls[0]?.[1])

        expect(retryAfter).toBe(86_400 - ((now / 1000) % 86_400))
    })
})
