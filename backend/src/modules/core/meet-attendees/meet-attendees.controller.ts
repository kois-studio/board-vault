import { Controller, Delete, Param, ParseIntPipe, Post, Req, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'

import { AuthGuard } from '../../../common/guards/auth.guard.js'
import { RateLimit, RateLimitGuard } from '../../../common/guards/rate-limit.guard.js'
import { RATE_LIMITS } from '../../../common/guards/rate-limits.js'
import { SuccessDto } from '../../../common/types/auth.type.js'
import { MeetAttendeeDto } from '../../../common/types/meet-attendee.type.js'

import { MeetAttendeesService } from './meet-attendees.service.js'

@UseGuards(AuthGuard)
@ApiTags('meetAttendees')
@ApiBearerAuth()
@Controller('meetAttendees')
export class MeetAttendeesController {
    constructor(private readonly meetAttendeesService: MeetAttendeesService) {}

    @UseGuards(RateLimitGuard)
    @Post(':meetId/:accountId')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Add a group member to a legacy meet compatibility record', deprecated: true })
    @ApiResponse({ status: 200, type: MeetAttendeeDto })
    @ApiResponse({ status: 403, description: 'Only the meeting creator may manage attendees.' })
    createMeetAttendee(
        @Req() request: { user: { userId: number } },
        @Param('meetId', ParseIntPipe) meetId: number,
        @Param('accountId', ParseIntPipe) accountId: number,
    ) {
        return this.meetAttendeesService.createMeetAttendee(request.user.userId, meetId, accountId)
    }

    @UseGuards(RateLimitGuard)
    @Delete(':meetId/:accountId')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Remove a group member from a legacy meet compatibility record', deprecated: true })
    @ApiResponse({ status: 200, type: SuccessDto })
    @ApiResponse({ status: 403, description: 'Only the meeting creator may manage attendees.' })
    deleteMeetAttendee(
        @Req() request: { user: { userId: number } },
        @Param('meetId', ParseIntPipe) meetId: number,
        @Param('accountId', ParseIntPipe) accountId: number,
    ) {
        return this.meetAttendeesService.deleteMeetAttendee(request.user.userId, meetId, accountId)
    }
}
