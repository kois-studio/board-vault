import { ResultSet } from '@libsql/client'
import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common'

import { requireEditionLanguage, validateOtherTitles } from '../../../common/i18n/edition-language.js'
import { gameProposalsSchema } from '../../../common/schemas/db-game-proposal.schema.js'
import { cacheKeys } from '../../common/cache/cache-keys.js'
import { CacheService } from '../../common/cache/cache.service.js'
import { DatabaseService } from '../../common/database/database.service.js'
import { normalizeTitle } from '../game-titles/normalize-title.js'
import { NotificationTypeEnum } from '../notifications/notifications-enum.type.js'

import type { Locale } from '../../../common/i18n/locale.js'
import type {
    GameProposalAddTo,
    GameProposalDto,
    ProposalOtherTitleDto,
    CreateGameProposalBody,
    UpdateGameProposalBody,
} from '../../../common/types/game-proposal.type.js'
import type { UserProposalStatsDto } from '../../../common/types/stats.type.js'

/**
 * How many proposals one account may have waiting for review. A proposal with `addTo` is on its proposer's shelf or
 * wishlist at once (#385); this bounds what one account can put there unreviewed, and the review queue.
 */
export const MAX_PENDING_PROPOSALS = 20

/** The `otherTitles` JSON column; anything unreadable counts as none. */
function parseOtherTitles(value: unknown): Array<ProposalOtherTitleDto> {
    if (!value) return []

    try {
        const parsed: unknown = JSON.parse(String(value))

        return Array.isArray(parsed)
            ? parsed
                  .filter(entry => entry && typeof entry.languageCode === 'string' && typeof entry.title === 'string')
                  .map(entry => ({ languageCode: entry.languageCode, title: entry.title }))
            : []
    } catch {
        return []
    }
}

@Injectable()
export class GameProposalService {
    private readonly LOGGER: Logger = new Logger(this.constructor.name)

    constructor(
        private readonly databaseService: DatabaseService,
        private readonly cacheService: CacheService,
    ) {}

    private _parseResultSet(resultSet: ResultSet): Array<GameProposalDto> {
        const proposals = resultSet.rows.map(row => ({
            id: Number(row[0]),
            submittedBy: Number(row[1]),
            status: String(row[2]) as 'pending' | 'approved' | 'rejected' | 'duplicate',
            title: String(row[3]),
            imageUrl: row[4] ? String(row[4]) : null,
            gameAvgDuration: row[5] ? Number(row[5]) : null,
            minPlayers: row[6] ? Number(row[6]) : null,
            maxPlayers: row[7] ? Number(row[7]) : null,
            proposedTags: row[8] ? String(row[8]) : null,
            notes: row[9] ? String(row[9]) : null,
            reviewedBy: row[10] ? Number(row[10]) : null,
            reviewedAt: row[11] ? String(row[11]) : null,
            reviewNotes: row[12] ? String(row[12]) : null,
            createdGameId: row[13] ? Number(row[13]) : null,
            submittedAt: String(row[14]),
            addTo: row[15] === 'shelf' || row[15] === 'wishlist' ? (row[15] as GameProposalAddTo) : null,
            // Proposals made before migration 0029 have no language: their titles are English.
            titleLanguage: row[16] ? String(row[16]) : 'en',
            otherTitles: parseOtherTitles(row[17]),
        }))

        return this._validateSchema(proposals)
    }

    private _validateSchema(proposals: Array<GameProposalDto>): Array<GameProposalDto> {
        const result = gameProposalsSchema.safeParse(proposals)

        if (!result.success) {
            this.LOGGER.error('Failed to parse GameProposals from database')
            return []
        }

        return result.data
    }

    async getGameProposals(): Promise<Array<GameProposalDto>> {
        this.LOGGER.log('Getting all game proposals')

        const resultSet = await this.databaseService.games.getGameProposals()
        const proposals = this._parseResultSet(resultSet)

        return proposals
    }

    async getGameProposalById(id: number): Promise<GameProposalDto> {
        this.LOGGER.log('Getting game proposal by id')

        const resultSet = await this.databaseService.games.getGameProposalById(id)
        const proposals = this._parseResultSet(resultSet)

        const [proposal] = proposals

        if (!proposal) {
            throw new NotFoundException(`Game proposal with id ${id} not found`)
        }

        return proposal
    }

    async getGameProposalsByStatus(status: 'pending' | 'approved' | 'rejected' | 'duplicate'): Promise<Array<GameProposalDto>> {
        this.LOGGER.log('Getting game proposals by status')

        const resultSet = await this.databaseService.games.getGameProposalsByStatus(status)
        const proposals = this._parseResultSet(resultSet)

        return proposals
    }

    async getGameProposalsBySubmitter(submittedBy: number): Promise<Array<GameProposalDto>> {
        this.LOGGER.log('Getting game proposals by submitter')

        const resultSet = await this.databaseService.games.getGameProposalsBySubmitter(submittedBy)
        const proposals = this._parseResultSet(resultSet)

        return proposals
    }

    async createGameProposal(submittedBy: number, proposalData: CreateGameProposalBody, locale: Locale): Promise<GameProposalDto> {
        this.LOGGER.log('Creating game proposal')

        const titleLanguage = proposalData.titleLanguage === undefined ? locale : requireEditionLanguage(proposalData.titleLanguage)
        const otherTitles = validateOtherTitles(titleLanguage, proposalData.otherTitles ?? [])

        await this.refuseGameAlreadyInCatalogue(proposalData.title)

        // Admins are told in the same transaction; the proposer is not notified of their own proposal.
        const { proposalId } = await this.databaseService.games.createGameProposal({
            submittedBy,
            title: proposalData.title,
            titleLanguage,
            otherTitles,
            imageUrl: proposalData.imageUrl,
            gameAvgDuration: proposalData.gameAvgDuration,
            minPlayers: proposalData.minPlayers,
            maxPlayers: proposalData.maxPlayers,
            proposedTags: proposalData.proposedTags,
            notes: proposalData.notes,
            addTo: proposalData.addTo ?? null,
            pendingLimit: MAX_PENDING_PROPOSALS,
            adminNotification: {
                type: NotificationTypeEnum.GAME_PROPOSAL_SUBMITTED,
                message: `New game proposal: "${proposalData.title}"`,
                data: { gameTitle: proposalData.title, submittedBy },
            },
        })

        // The submissions page reads the counts again right after this; they must include it (#295).
        await this.cacheService.deleteOne(cacheKeys.proposalStats(submittedBy))

        return this.getGameProposalById(proposalId)
    }

    /**
     * A proposal for a game the catalogue has, under any of its editions' titles, is refused with the game, so the app
     * can offer it instead (#345). Only exact titles, normalized as editions are: "catan", "Catan " and "CATAN" match
     * Catan, "Catan: Seafarers" does not.
     */
    private async refuseGameAlreadyInCatalogue(title: string): Promise<void> {
        const normalized = normalizeTitle(title)

        if (!normalized) return
        const row = (await this.databaseService.games.findGameByNormalizedTitle(normalized)).rows[0]

        if (!row) return
        throw new ConflictException({
            statusCode: 409,
            code: 'GAME_ALREADY_IN_CATALOGUE',
            message: `"${String(row[1])}" is already in Board Vault.`,
            context: { gameId: Number(row[0]), gameTitle: String(row[1]) },
        })
    }

    async updateGameProposal(id: number, updateData: UpdateGameProposalBody, reviewedBy?: number): Promise<GameProposalDto> {
        this.LOGGER.log('Updating game proposal')

        const updatePayload: UpdateGameProposalBody & { reviewedBy?: number } = { ...updateData }

        if (reviewedBy !== undefined) {
            updatePayload.reviewedBy = reviewedBy
        }

        await this.databaseService.games.updateGameProposal(id, updatePayload)

        return this.getGameProposalById(id)
    }

    async deleteGameProposalById(id: number): Promise<{ success: boolean }> {
        this.LOGGER.log('Deleting game proposal')

        // Read first: whose counts change. A proposal that is already gone is still a success.
        const [proposal] = this._parseResultSet(await this.databaseService.games.getGameProposalById(id))

        await this.databaseService.games.deleteGameProposalById(id)
        if (proposal) await this.cacheService.deleteOne(cacheKeys.proposalStats(proposal.submittedBy))

        return { success: true }
    }

    async approveGameProposal(id: number, reviewedBy: number, reviewNotes?: string, createdGameId?: number): Promise<GameProposalDto> {
        this.LOGGER.log('Approving game proposal')

        const proposal = await this.updateGameProposal(
            id,
            {
                status: 'approved',
                reviewNotes,
                createdGameId,
            },
            reviewedBy,
        )

        // Clear user proposal stats cache
        await this.cacheService.deleteOne(cacheKeys.proposalStats(proposal.submittedBy))

        return proposal
    }

    async rejectGameProposal(id: number, reviewedBy: number, reviewNotes: string): Promise<GameProposalDto> {
        this.LOGGER.log('Rejecting game proposal')

        const proposal = await this.updateGameProposal(
            id,
            {
                status: 'rejected',
                reviewNotes,
            },
            reviewedBy,
        )

        // Clear user proposal stats cache
        await this.cacheService.deleteOne(cacheKeys.proposalStats(proposal.submittedBy))

        return proposal
    }

    async getUserProposalStats(userId: number): Promise<UserProposalStatsDto> {
        this.LOGGER.log('Getting user proposal stats')

        // Try to get from cache first
        const cachedStats = await this.cacheService.get(cacheKeys.proposalStats(userId))

        if (cachedStats) {
            return cachedStats as UserProposalStatsDto
        }

        // Get all proposals for the user
        const proposals = await this.getGameProposalsBySubmitter(userId)

        // Calculate stats
        const totalProposals = proposals.length
        const approvedProposals = proposals.filter(p => p.status === 'approved').length
        const rejectedProposals = proposals.filter(p => p.status === 'rejected').length
        const duplicateProposals = proposals.filter(p => p.status === 'duplicate').length
        const pendingProposals = proposals.filter(p => p.status === 'pending').length

        const approvalRate = totalProposals > 0 ? (approvedProposals / totalProposals) * 100 : 0

        // Calculate reputation score (0-100)
        // Formula: (approved * 10) + (rejected * -5) + (duplicate * -2) + (pending * 0)
        const reputationScore = Math.max(0, Math.min(100, approvedProposals * 10 + rejectedProposals * -5 + duplicateProposals * -2))

        const stats: UserProposalStatsDto = {
            totalProposals,
            approvedProposals,
            rejectedProposals,
            duplicateProposals,
            pendingProposals,
            approvalRate: Math.round(approvalRate * 100) / 100, // Round to 2 decimal places
            reputationScore: Math.round(reputationScore),
        }

        // Cache the stats for an hour (`short`)
        await this.cacheService.set(cacheKeys.proposalStats(userId), stats, 'short')

        return stats
    }
}
