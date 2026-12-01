import {
    Body,
    Controller,
    Delete,
    Get,
    Param,
    ParseIntPipe,
    ParseBoolPipe,
    DefaultValuePipe,
    HttpCode,
    Patch,
    Post,
    Query,
    Put,
    Req,
    UseGuards,
    UsePipes,
    ValidationPipe,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'

import { RequestLocale } from '../../../common/decorators/request-locale.decorator.js'
import { AuthGuard } from '../../../common/guards/auth.guard.js'
import { GroupPeopleFeatureGuard } from '../../../common/guards/group-people-feature.guard.js'
import { RateLimit, RateLimitGuard } from '../../../common/guards/rate-limit.guard.js'
import { RATE_LIMITS } from '../../../common/guards/rate-limits.js'
import { GameCompleteDto } from '../../../common/types/game.type.js'
import {
    CreateGroupPersonBody,
    GroupPersonDto,
    GroupPersonGameOwnershipDto,
    GroupPersonGamePreferenceDto,
    GroupPeopleResponseDto,
    GroupPersonCatalogQuery,
    UpdateGroupPersonBody,
    UpdateGroupPersonOwnershipBody,
    UpdateGroupPersonPreferenceBody,
    ClaimGroupPersonBody,
    GroupPersonChoicesResponseDto,
    GroupPersonTakeoversResponseDto,
    UndoGroupPersonTakeoverResponseDto,
} from '../../../common/types/group-person.type.js'

import { GroupPeopleService } from './group-people.service.js'

import type { Locale } from '../../../common/i18n/locale.js'

@UseGuards(AuthGuard, GroupPeopleFeatureGuard)
@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }))
@ApiTags('group-people')
@ApiBearerAuth()
@Controller()
export class GroupPeopleController {
    constructor(private readonly groupPeopleService: GroupPeopleService) {}

    @Get('groups/:groupId/people')
    @ApiOperation({ summary: 'List active people represented in a group' })
    @ApiResponse({ status: 200, type: GroupPeopleResponseDto })
    async getPeople(
        @Req() request: { user: { userId: number } },
        @Param('groupId', ParseIntPipe) groupId: number,
        @Query('includeArchived', new DefaultValuePipe(false), ParseBoolPipe) includeArchived: boolean,
    ) {
        return { people: await this.groupPeopleService.getWorkspace(request.user.userId, groupId, includeArchived) }
    }

    @Get('groups/:groupId/people/catalog')
    @ApiOperation({ summary: 'List catalog games available for group-person assertions' })
    @ApiResponse({ status: 200, type: [GameCompleteDto] })
    async getCatalog(
        @Req() request: { user: { userId: number } },
        @Param('groupId', ParseIntPipe) groupId: number,
        @Query() query: GroupPersonCatalogQuery,
        @RequestLocale() locale: Locale,
    ) {
        return this.groupPeopleService.getCatalog(request.user.userId, groupId, locale, query.search)
    }

    @Get('groups/:groupId/people/choices')
    @ApiOperation({ summary: 'List the people without an account the caller may take over ("this is me", #278)' })
    @ApiResponse({ status: 200, type: GroupPersonChoicesResponseDto })
    async getChoices(
        @Req() request: { user: { userId: number } },
        @Param('groupId', ParseIntPipe) groupId: number,
        @RequestLocale() locale: Locale,
    ) {
        return { choices: await this.groupPeopleService.getChoices(request.user.userId, groupId, locale) }
    }

    @Get('groups/:groupId/people/takeovers')
    @ApiOperation({ summary: 'List the takeovers of group people that can still be undone (ADR-0027)' })
    @ApiResponse({ status: 200, type: GroupPersonTakeoversResponseDto })
    async getTakeovers(@Req() request: { user: { userId: number } }, @Param('groupId', ParseIntPipe) groupId: number) {
        return { takeovers: await this.groupPeopleService.getTakeovers(request.user.userId, groupId) }
    }

    @UseGuards(RateLimitGuard)
    @Post('groups/:groupId/people')
    @RateLimit(RATE_LIMITS.addGroupPerson)
    @ApiOperation({ summary: 'Create a placeholder person in a group' })
    @ApiResponse({ status: 201, type: GroupPersonDto })
    createPerson(
        @Req() request: { user: { userId: number } },
        @Param('groupId', ParseIntPipe) groupId: number,
        @Body() body: CreateGroupPersonBody,
    ) {
        return this.groupPeopleService.create(request.user.userId, groupId, body)
    }

    @UseGuards(RateLimitGuard)
    @Patch('groups/:groupId/people/:personId')
    @RateLimit(RATE_LIMITS.editGroupPeople)
    @ApiOperation({ summary: 'Update or archive a group person' })
    @ApiResponse({ status: 200, type: GroupPersonDto })
    @ApiResponse({
        status: 400,
        description: 'A member shows the name and avatar of their own profile: only a person without an account is renamed here.',
    })
    updatePerson(
        @Req() request: { user: { userId: number } },
        @Param('groupId', ParseIntPipe) groupId: number,
        @Param('personId', ParseIntPipe) personId: number,
        @Body() body: UpdateGroupPersonBody,
    ) {
        return this.groupPeopleService.update(request.user.userId, groupId, personId, body)
    }

    @UseGuards(RateLimitGuard)
    @Post('groups/:groupId/people/:personId/takeover/undo')
    @RateLimit(RATE_LIMITS.editGroupPeople)
    @HttpCode(200)
    @ApiOperation({ summary: 'Undo a takeover: give the person back as it was, within 30 days (ADR-0027)' })
    @ApiResponse({ status: 200, type: UndoGroupPersonTakeoverResponseDto })
    @ApiResponse({ status: 404, description: 'Nothing to undo: no takeover, already undone, or older than 30 days.' })
    undoTakeover(
        @Req() request: { user: { userId: number } },
        @Param('groupId', ParseIntPipe) groupId: number,
        @Param('personId', ParseIntPipe) personId: number,
    ) {
        return this.groupPeopleService.undoTakeover(request.user.userId, groupId, personId)
    }

    @UseGuards(RateLimitGuard)
    @Post('groups/:groupId/people/:personId/claim')
    @RateLimit(RATE_LIMITS.editGroupPeople)
    @ApiOperation({ summary: 'Take over a person without an account as the authenticated account ("this is me", #278)' })
    claimPerson(
        @Req() request: { user: { userId: number } },
        @Param('groupId', ParseIntPipe) groupId: number,
        @Param('personId', ParseIntPipe) personId: number,
        @Body() body: ClaimGroupPersonBody,
    ) {
        return this.groupPeopleService.claim(request.user.userId, groupId, personId, body)
    }

    @UseGuards(RateLimitGuard)
    @Post('groups/:groupId/people/join')
    @RateLimit(RATE_LIMITS.editGroupPeople)
    @ApiOperation({ summary: 'Join a group as a new linked group person' })
    @ApiResponse({ status: 201, type: GroupPersonDto })
    joinAsNewPerson(@Req() request: { user: { userId: number } }, @Param('groupId', ParseIntPipe) groupId: number) {
        return this.groupPeopleService.joinAsNewPerson(request.user.userId, groupId)
    }

    @Get('groups/:groupId/people/:personId/ownership')
    @ApiOperation({ summary: 'List group-person game ownership assertions' })
    @ApiResponse({ status: 200, type: [GroupPersonGameOwnershipDto] })
    getOwnership(
        @Req() request: { user: { userId: number } },
        @Param('groupId', ParseIntPipe) groupId: number,
        @Param('personId', ParseIntPipe) personId: number,
    ) {
        return this.groupPeopleService.getOwnership(request.user.userId, groupId, personId)
    }

    @UseGuards(RateLimitGuard)
    @Put('groups/:groupId/people/:personId/ownership')
    @RateLimit(RATE_LIMITS.editGroupPeople)
    @ApiOperation({ summary: 'Set a group-person game ownership assertion' })
    @ApiResponse({ status: 200, description: 'Ownership assertion saved' })
    updateOwnership(
        @Req() request: { user: { userId: number } },
        @Param('groupId', ParseIntPipe) groupId: number,
        @Param('personId', ParseIntPipe) personId: number,
        @Body() body: UpdateGroupPersonOwnershipBody,
    ) {
        return this.groupPeopleService.updateOwnership(request.user.userId, groupId, personId, body)
    }

    @Get('groups/:groupId/people/:personId/preferences')
    @ApiOperation({ summary: 'List group-person game preferences' })
    @ApiResponse({ status: 200, type: [GroupPersonGamePreferenceDto] })
    getPreferences(
        @Req() request: { user: { userId: number } },
        @Param('groupId', ParseIntPipe) groupId: number,
        @Param('personId', ParseIntPipe) personId: number,
    ) {
        return this.groupPeopleService.getPreferences(request.user.userId, groupId, personId)
    }

    @UseGuards(RateLimitGuard)
    @Put('groups/:groupId/people/:personId/preferences')
    @RateLimit(RATE_LIMITS.editGroupPeople)
    @ApiOperation({ summary: 'Set a group-person game preference' })
    @ApiResponse({ status: 200, description: 'Preference saved' })
    updatePreference(
        @Req() request: { user: { userId: number } },
        @Param('groupId', ParseIntPipe) groupId: number,
        @Param('personId', ParseIntPipe) personId: number,
        @Body() body: UpdateGroupPersonPreferenceBody,
    ) {
        return this.groupPeopleService.updatePreference(request.user.userId, groupId, personId, body)
    }

    @UseGuards(RateLimitGuard)
    @Delete('groups/:groupId/people/:personId/preferences/:gameId')
    @RateLimit(RATE_LIMITS.editGroupPeople)
    @ApiOperation({ summary: 'Remove a group-person game preference' })
    @ApiResponse({ status: 200, description: 'Preference removed' })
    deletePreference(
        @Req() request: { user: { userId: number } },
        @Param('groupId', ParseIntPipe) groupId: number,
        @Param('personId', ParseIntPipe) personId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
    ) {
        return this.groupPeopleService.deletePreference(request.user.userId, groupId, personId, gameId)
    }
}
