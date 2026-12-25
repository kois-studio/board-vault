import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Req, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'

import { AuthGuard } from '../../../common/guards/auth.guard.js'
import { GroupOwnerGuard } from '../../../common/guards/group-owner.guard.js'
import { RateLimit, RateLimitGuard } from '../../../common/guards/rate-limit.guard.js'
import { SuccessDto } from '../../../common/types/auth.type.js'
import {
    CreateInvitationBody,
    CreateInvitationByUsernameBody,
    CreateInvitationByUsernameRequestBody,
    CreateInvitationRequestBody,
    InvitationDto,
} from '../../../common/types/invitation.type.js'
import { UserPublicDto } from '../../../common/types/user.type.js'

import { InvitationsService } from './invitations.service.js'

const ALREADY_THERE = 'Already in the group (`code` ALREADY_IN_GROUP) or already invited to it (`code` ALREADY_INVITED)'

@UseGuards(AuthGuard)
@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }))
@ApiTags('invitations')
@ApiBearerAuth()
@Controller('invitations')
export class InvitationsController {
    constructor(private readonly invitationsService: InvitationsService) {}

    @Get('/')
    @ApiOperation({ summary: 'Get all invitations', deprecated: true })
    @ApiResponse({ status: 200, type: [InvitationDto], description: 'List of all invitations' })
    async getInvitations(@Req() request: { user: { userId: number } }) {
        return this.invitationsService.getInvitations(request.user.userId)
    }

    @UseGuards(GroupOwnerGuard, RateLimitGuard)
    @RateLimit(60, 3600)
    @Post('/')
    @ApiOperation({ summary: 'Create a new invitation', deprecated: true })
    @ApiResponse({ status: 201, type: SuccessDto, description: 'The invitation has been succesfully created' })
    @ApiResponse({ status: 409, description: ALREADY_THERE })
    async createInvitation(@Req() request: { user: { userId: number } }, @Body() invitationDto: CreateInvitationRequestBody) {
        return this.invitationsService.createInvitation({
            ...invitationDto,
            fromAccountId: request.user.userId,
        } as CreateInvitationBody)
    }

    @Get('/:invitationId')
    @ApiOperation({ summary: 'Get invitation by id', deprecated: true })
    @ApiResponse({ status: 200, type: InvitationDto, description: 'Invitation found' })
    @ApiResponse({ status: 404, description: 'Invitation not found' })
    getInvitationById(@Req() request: { user: { userId: number } }, @Param('invitationId', ParseIntPipe) invitationId: number) {
        return this.invitationsService.getInvitationByIdForAccount(invitationId, request.user.userId)
    }

    @UseGuards(GroupOwnerGuard, RateLimitGuard)
    @RateLimit(60, 3600)
    @Post('/byUsername')
    @ApiOperation({ summary: 'Create a new invitation' })
    @ApiResponse({ status: 201, type: UserPublicDto, description: 'The invitation has been succesfully created' })
    @ApiResponse({ status: 404, description: 'User not found' })
    @ApiResponse({ status: 409, description: ALREADY_THERE })
    async createInvitationByUsername(
        @Req() request: { user: { userId: number } },
        @Body() invitationDto: CreateInvitationByUsernameRequestBody,
    ) {
        return this.invitationsService.createInvitationByUsername({
            ...invitationDto,
            fromAccountId: request.user.userId,
        } as CreateInvitationByUsernameBody)
    }

    @Delete('/:invitationId')
    @ApiOperation({ summary: 'Delete a invitation by Id' })
    @ApiResponse({ status: 200, type: SuccessDto, description: 'The invitation has been succesfully deleted' })
    async deleteInvitationById(@Req() request: { user: { userId: number } }, @Param('invitationId', ParseIntPipe) invitationId: number) {
        return this.invitationsService.deleteInvitationById(invitationId, request.user.userId)
    }

    @Post('/:invitationId/reject')
    @ApiOperation({ summary: 'Reject -> add to group -> notify' })
    @ApiResponse({ status: 200, type: SuccessDto, description: 'The invitation has been rejected' })
    async rejectInvitation(@Req() request: { user: { userId: number } }, @Param('invitationId', ParseIntPipe) invitationId: number) {
        return this.invitationsService.rejectInvitation(invitationId, request.user.userId)
    }
}
