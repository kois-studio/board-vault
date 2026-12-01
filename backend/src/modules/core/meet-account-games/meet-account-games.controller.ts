import { Controller, Delete, Param, ParseIntPipe, Post, Req, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'

import { AuthGuard } from '../../../common/guards/auth.guard.js'
import { RateLimit, RateLimitGuard } from '../../../common/guards/rate-limit.guard.js'
import { RATE_LIMITS } from '../../../common/guards/rate-limits.js'
import { SuccessDto } from '../../../common/types/auth.type.js'
import { MeetAccountGameDto } from '../../../common/types/meet-account-game.type.js'

import { MeetAccountGamesService } from './meet-account-games.service.js'

@UseGuards(AuthGuard)
@ApiTags('meetAccountGames')
@ApiBearerAuth()
@Controller('meetAccountGames')
export class MeetAccountGamesController {
    constructor(private readonly meetAccountGamesService: MeetAccountGamesService) {}

    @UseGuards(RateLimitGuard)
    @Post(':accountId/:meetId/:gameId')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Create a legacy per-account played-game link', deprecated: true })
    @ApiResponse({ status: 200, type: MeetAccountGameDto, description: 'The meetAccountGames has been successfully created.' })
    @ApiResponse({ status: 404, description: 'MeetId not found.' })
    createMeetAccountGame(
        @Req() request: { user: { userId: number } },
        @Param('meetId', ParseIntPipe) meetId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
    ) {
        return this.meetAccountGamesService.createMeetAccountGameForAccount(request.user.userId, meetId, gameId)
    }

    @UseGuards(RateLimitGuard)
    @Delete(':accountId/:meetId/:gameId')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Delete a legacy per-account played-game link', deprecated: true })
    @ApiResponse({ status: 200, type: SuccessDto, description: 'The meetGames has been successfully updated.' })
    @ApiResponse({ status: 404, description: 'MeetId not found.' })
    updateMeetAccountGame(
        @Req() request: { user: { userId: number } },
        @Param('meetId', ParseIntPipe) meetId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
    ) {
        return this.meetAccountGamesService.deleteMeetAccountGameForAccount(request.user.userId, meetId, gameId)
    }
}
