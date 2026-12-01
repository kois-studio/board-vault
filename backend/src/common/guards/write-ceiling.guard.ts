import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants'
import { Reflector } from '@nestjs/core'

import { CacheService } from '../../modules/common/cache/cache.service.js'

import { AdminGuard } from './admin.guard.js'
import { spendBudget, tooManyRequests } from './rate-limit.guard.js'
import { WRITE_CEILINGS } from './rate-limits.js'

export const NO_WRITE_CEILING_METADATA = 'board-vault:no-write-ceiling'

/** Leaves a route out of the write ceiling. Only for writes that already have a tighter budget of their own and run on every page (page views). */
export const NoWriteCeiling = () => SetMetadata(NO_WRITE_CEILING_METADATA, true)

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** The budget's name in the counter key: one per account and window, shared by every route. */
export const ceilingScope = (windowSeconds: number) => `writes:${windowSeconds}`

/**
 * One budget for all of an account's writes, whatever the route (#384): a safety net under the per-route limits,
 * so a route that forgot its own can't be used to fill the database. Registered once for the whole app (`APP_GUARD`),
 * so it runs before each route's own guards.
 *
 * Counts only signed-in writes (`POST`, `PUT`, `PATCH`, `DELETE`). Anonymous writes are turned away by `AuthGuard` or
 * have their own per-IP limit (`POST /problems`); administration routes are left out, as are routes marked
 * `@NoWriteCeiling()`. Two Redis commands per write; fails open without Redis, like `RateLimitGuard`.
 */
@Injectable()
export class WriteCeilingGuard implements CanActivate {
    constructor(
        private readonly cacheService: CacheService,
        private readonly reflector: Reflector,
    ) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        if (context.getType() !== 'http') return true

        const request = context.switchToHttp().getRequest<{ method?: string; user?: { userId?: number } }>()
        const userId = request.user?.userId

        if (userId === undefined || !WRITE_METHODS.has(request.method ?? '')) return true
        if (!this.cacheService.isEnabled()) return true

        const targets = [context.getHandler(), context.getClass()]

        if (this.reflector.getAllAndOverride<boolean>(NO_WRITE_CEILING_METADATA, targets)) return true
        if (this.reflector.getAllAndMerge<Array<unknown>>(GUARDS_METADATA, targets).includes(AdminGuard)) return true

        const caller = `account:${userId}`
        const answers = await Promise.all(
            WRITE_CEILINGS.map(ceiling => spendBudget(this.cacheService, ceilingScope(ceiling.windowSeconds), caller, ceiling)),
        )
        const refused = answers.flatMap(answer => (answer.allowed ? [] : [answer.retryAfterSeconds]))

        if (refused.length > 0) {
            throw tooManyRequests(context, Math.max(...refused))
        }

        return true
    }
}
