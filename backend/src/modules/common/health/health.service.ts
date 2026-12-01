import { Injectable } from '@nestjs/common'

import { CacheService } from '../cache/cache.service.js'
import { DatabaseService } from '../database/database.service.js'

import type { LivenessDto, ReadinessDto, ReadinessChecksDto } from '../../../common/types/health.type.js'

/**
 * How long one server instance reuses its readiness answer. `/health/ready` is public: without this, each request
 * would cost two database reads and one Redis command, and Upstash's free plan counts commands (#384).
 */
export const READINESS_REUSE_MS = 10_000

@Injectable()
export class HealthService {
    private lastReadiness: { at: number; answer: Promise<ReadinessDto> } | null = null

    constructor(
        private readonly databaseService: DatabaseService,
        private readonly cacheService: CacheService,
    ) {}

    getLiveness(): LivenessDto {
        return { status: 'ok' }
    }

    /** Checked at most once every `READINESS_REUSE_MS` per instance; requests in between share the answer. */
    getReadiness(now = Date.now()): Promise<ReadinessDto> {
        if (this.lastReadiness && now - this.lastReadiness.at < READINESS_REUSE_MS) return this.lastReadiness.answer

        const answer = this.checkReadiness()

        this.lastReadiness = { at: now, answer }
        // A check that throws is not kept: the next request checks again.
        answer.catch(() => {
            if (this.lastReadiness?.answer === answer) this.lastReadiness = null
        })
        return answer
    }

    private async checkReadiness(): Promise<ReadinessDto> {
        const [database, cache] = await Promise.all([
            this.databaseService
                .checkHealth()
                .then(() => 'up' as const)
                .catch(() => 'down' as const),
            this.cacheService.checkHealth(),
        ])
        const schema: ReadinessChecksDto['schema'] =
            database === 'up'
                ? await this.databaseService
                      .hasCurrentSchema()
                      .then(current => (current ? 'up' : 'down'))
                      .catch(() => 'down')
                : 'down'
        const checks: ReadinessChecksDto = { database, cache, schema }

        return {
            status: database === 'up' && schema === 'up' && cache !== 'down' ? 'ready' : 'not_ready',
            checks,
        }
    }
}
