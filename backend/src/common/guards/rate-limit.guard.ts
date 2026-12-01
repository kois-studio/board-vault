import { createHmac } from 'node:crypto'

import { CanActivate, CustomDecorator, ExecutionContext, HttpException, HttpStatus, Injectable, SetMetadata } from '@nestjs/common'
import { Reflector } from '@nestjs/core'

import { CacheService, RATE_LIMIT_KEY_PREFIX } from '../../modules/common/cache/cache.service.js'

export const RATE_LIMIT_METADATA = 'board-vault:rate-limit'

export type RateLimitOptions = {
    limit: number
    windowSeconds: number
    /**
     * Routes with the same bucket spend one budget, such as the three ways to create a session.
     * Without it, each route has its own.
     */
    bucket?: string
}

/** Required in production (`validateEnv`); locally the counters work without it. */
const rateLimitKeySecret = (): string => process.env.RATE_LIMIT_KEY_SECRET?.trim() ?? ''

/** A per-account (or per-IP when anonymous) budget for one route or one shared bucket; see `rate-limits.ts`. */
export function RateLimit(options: RateLimitOptions): CustomDecorator<string>
export function RateLimit(limit: number, windowSeconds: number): CustomDecorator<string>
export function RateLimit(limitOrOptions: number | RateLimitOptions, windowSeconds?: number): CustomDecorator<string> {
    const options = typeof limitOrOptions === 'number' ? { limit: limitOrOptions, windowSeconds: windowSeconds! } : limitOrOptions

    return SetMetadata(RATE_LIMIT_METADATA, options)
}

type RateLimitedRequest = {
    ip?: string
    user?: { userId?: number }
    path?: string
    route?: { path?: string }
    socket?: { remoteAddress?: string }
}

type HeaderResponse = { setHeader?: (name: string, value: string) => unknown }

/**
 * Signed-in callers share one budget per account across devices and networks. Anonymous callers are keyed by
 * client address, which is the real client IP on Vercel because main.ts trusts its proxy hop.
 */
export const rateLimitCaller = (request: RateLimitedRequest): string =>
    request.user?.userId !== undefined ? `account:${request.user.userId}` : `ip:${request.ip ?? request.socket?.remoteAddress ?? 'unknown'}`

/**
 * Callers already over a budget in the current window, with when that window ends. Each server instance keeps its
 * own, so a flood is turned away without spending a Redis command per request (Upstash's free plan counts them).
 * A fixed window never lets a caller back in before it ends, so this agrees with Redis (unless Redis loses the counter
 * mid-window; then this instance still refuses until the window ends, which is the stricter answer).
 */
const overLimitUntil = new Map<string, number>()
const OVER_LIMIT_MEMORY = 10_000

/** For tests: starts this process's memory of over-limit callers afresh. */
export const forgetOverLimitCallers = (): void => overLimitUntil.clear()

const rememberOverLimit = (identifier: string, until: number, now: number): void => {
    if (overLimitUntil.size >= OVER_LIMIT_MEMORY) {
        for (const [key, end] of overLimitUntil) if (end <= now) overLimitUntil.delete(key)
        // Still full of live entries: the oldest go first (a Map keeps insertion order).
        for (const key of overLimitUntil.keys()) {
            if (overLimitUntil.size < OVER_LIMIT_MEMORY) break
            overLimitUntil.delete(key)
        }
    }
    overLimitUntil.set(identifier, until)
}

/**
 * The Redis key that counts `caller` against the budget `scope` in the window holding `now`. A keyed hash, so a
 * stored key can't be reversed to an IP address or an account id by trying them all (#321). Changing the secret
 * only restarts the counters.
 */
export const rateLimitKey = (scope: string, caller: string, windowSeconds: number, now = Date.now()): string => {
    const bucket = Math.floor(now / (windowSeconds * 1000))

    return `${RATE_LIMIT_KEY_PREFIX}${createHmac('sha256', rateLimitKeySecret()).update(`${scope}:${caller}:${bucket}`).digest('hex')}`
}

export type BudgetAnswer = { allowed: true } | { allowed: false; retryAfterSeconds: number }

/**
 * Counts one request against a fixed-window budget and says whether it fits. `scope` names the budget (a route path
 * or a bucket). Without Redis, or while it fails, every request fits: rate limits fail open, and production requires
 * Redis (`validateEnv`).
 */
export async function spendBudget(
    cacheService: CacheService,
    scope: string,
    caller: string,
    budget: { limit: number; windowSeconds: number },
    now = Date.now(),
): Promise<BudgetAnswer> {
    const windowMs = budget.windowSeconds * 1000
    const windowEnd = (Math.floor(now / windowMs) + 1) * windowMs
    const key = rateLimitKey(scope, caller, budget.windowSeconds, now)
    const retryAfterSeconds = Math.max(1, Math.ceil((windowEnd - now) / 1000))
    const knownUntil = overLimitUntil.get(key)

    if (knownUntil !== undefined) {
        if (knownUntil > now) return { allowed: false, retryAfterSeconds }
        overLimitUntil.delete(key)
    }

    const count = await cacheService.increment(key, budget.windowSeconds)

    if (count !== null && count > budget.limit) {
        rememberOverLimit(key, windowEnd, now)
        return { allowed: false, retryAfterSeconds }
    }

    return { allowed: true }
}

/** The 429 answer: `Retry-After` says in how many seconds the window ends; the body's code is `TOO_MANY_REQUESTS`. */
export function tooManyRequests(context: ExecutionContext, retryAfterSeconds: number): HttpException {
    const http = context.switchToHttp() as { getResponse?: () => HeaderResponse | undefined }

    http.getResponse?.()?.setHeader?.('Retry-After', String(retryAfterSeconds))

    return new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS)
}

@Injectable()
export class RateLimitGuard implements CanActivate {
    constructor(
        private readonly cacheService: CacheService,
        private readonly reflector: Reflector,
    ) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const options = this.reflector.getAllAndOverride<RateLimitOptions>(RATE_LIMIT_METADATA, [context.getHandler(), context.getClass()])

        if (!options) {
            return true
        }

        const request = context.switchToHttp().getRequest<RateLimitedRequest>()
        const scope = options.bucket ?? request.route?.path ?? request.path ?? 'unknown'
        const answer = await spendBudget(this.cacheService, scope, rateLimitCaller(request), options)

        // Redis is intentionally optional for local development. Production must
        // keep it enabled or this guard will fail open.
        if (!answer.allowed) {
            throw tooManyRequests(context, answer.retryAfterSeconds)
        }

        return true
    }
}
