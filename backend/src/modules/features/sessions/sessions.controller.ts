import {
    applyDecorators,
    Body,
    Controller,
    Delete,
    Get,
    Param,
    ParseIntPipe,
    Patch,
    Post,
    Put,
    Req,
    UseGuards,
    UsePipes,
    ValidationPipe,
} from '@nestjs/common'
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'

import { AuthGuard } from '../../../common/guards/auth.guard.js'
import { RateLimit, RateLimitGuard } from '../../../common/guards/rate-limit.guard.js'
import { RATE_LIMITS } from '../../../common/guards/rate-limits.js'
import { IDEMPOTENCY_KEY_HEADER, readIdempotencyKey, type IdempotentRequest } from '../../../common/http/idempotency.js'
import { MeetWithAttendeesAndGames } from '../../../common/types/meet.type.js'
import {
    CorrectSessionBody,
    UpdatePlayResultsBody,
    SessionRecordingDto,
    LiveSessionCreatedDto,
    CreatePlaySessionBody,
    CreateScheduledSessionBody,
    ScheduledSessionCreatedDto,
    SessionAttendeesUpdatedDto,
    SessionShortlistUpdatedDto,
    SessionGameProposedDto,
    SessionGameVotesUpdatedDto,
    SessionGameBringersUpdatedDto,
    SessionNotOwnedGamesUpdatedDto,
    SetSessionGameBringerBody,
    SessionPlayedGamesUpdatedDto,
    SessionCreatedDto,
    SessionRsvpUpdatedDto,
    SessionAttendanceUpdatedDto,
    SessionStatusUpdatedDto,
    UpdateSessionAttendeesBody,
    UpdateSessionShortlistBody,
    MarkPlayedGameBody,
    ChangeAttendanceBody,
    ChangeGamePlayerBody,
    ChangeSessionInviteBody,
    ChangeShortlistBody,
    UpdateSessionPlayedGamesBody,
    UpdateSessionRsvpBody,
    UpdateSessionAttendanceBody,
    UpdateSessionStatusBody,
    UpdateGameResultsBody,
    GameResultsUpdatedDto,
} from '../../../common/types/session.type.js'

import { SessionRecordingService } from './session-recording.service.js'
import { SessionsService } from './sessions.service.js'

@UseGuards(AuthGuard)
@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }))
@ApiTags('sessions')
@ApiBearerAuth()
@Controller('sessions')
export class SessionsController {
    constructor(
        private readonly sessionsService: SessionsService,
        private readonly recordings: SessionRecordingService,
    ) {}

    @Get(':sessionId/recording')
    @ApiResponse({ status: 200, type: SessionRecordingDto })
    getRecording(@Req() request: { user: { userId: number } }, @Param('sessionId', ParseIntPipe) sessionId: number) {
        return this.recordings.get(request.user.userId, sessionId)
    }

    @UseGuards(RateLimitGuard)
    @Put(':sessionId/recording')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiResponse({ status: 200, type: SessionRecordingDto })
    @ApiResponse({ status: 409, description: 'The recording changed; reload before correcting it.' })
    correctRecording(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Body() body: CorrectSessionBody,
    ) {
        return this.recordings.correct(request.user.userId, sessionId, body)
    }

    @UseGuards(RateLimitGuard)
    @Put(':sessionId/plays/:position/results')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiResponse({ status: 200, type: SessionRecordingDto })
    resultsForPlay(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Param('position', ParseIntPipe) position: number,
        @Body() body: UpdatePlayResultsBody,
    ) {
        return this.recordings.results(request.user.userId, sessionId, position, body)
    }

    @UseGuards(RateLimitGuard)
    @Post('live')
    @RateLimit(RATE_LIMITS.createSession)
    @IdempotencyKeyHeader()
    @ApiResponse({ status: 201, type: LiveSessionCreatedDto })
    @IdempotencyResponses()
    startLive(@Req() request: CreatingRequest, @Body() body: CreateScheduledSessionBody) {
        return this.sessionsService.createScheduledSession(request.user.userId, body, true, idempotencyOf(request))
    }

    @Get(':sessionId')
    @ApiOperation({ summary: 'Get a session with attendees and planned/played games' })
    @ApiResponse({ status: 200, type: MeetWithAttendeesAndGames })
    @ApiResponse({ status: 404, description: 'Session not found or not visible to the current member.' })
    getSessionDetails(@Req() request: { user: { userId: number } }, @Param('sessionId', ParseIntPipe) sessionId: number) {
        return this.sessionsService.getSessionDetails(request.user.userId, sessionId)
    }

    @UseGuards(RateLimitGuard)
    @Post()
    @RateLimit(RATE_LIMITS.createSession)
    @ApiOperation({ summary: 'Create a completed play session from selected attendees and games' })
    @IdempotencyKeyHeader()
    @ApiResponse({ status: 201, type: SessionCreatedDto })
    @IdempotencyResponses('The selected group, attendees, games, or participants are invalid.')
    createCompletedSession(@Req() request: CreatingRequest, @Body() body: CreatePlaySessionBody) {
        return this.sessionsService.createCompletedSession(request.user.userId, body, idempotencyOf(request))
    }

    @UseGuards(RateLimitGuard)
    @Post('scheduled')
    @RateLimit(RATE_LIMITS.createSession)
    @ApiOperation({ summary: 'Schedule a session for a group' })
    @IdempotencyKeyHeader()
    @ApiResponse({ status: 201, type: ScheduledSessionCreatedDto })
    @IdempotencyResponses()
    createScheduledSession(@Req() request: CreatingRequest, @Body() body: CreateScheduledSessionBody) {
        return this.sessionsService.createScheduledSession(request.user.userId, body, false, idempotencyOf(request))
    }

    @UseGuards(RateLimitGuard)
    @Patch(':sessionId/attendees')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({
        summary: 'Replace the attendees of an editable session',
        description:
            'A list left out stays as it is. Replaced by the route for one person: a list read earlier undoes later invites (#459).',
        deprecated: true,
    })
    @ApiResponse({ status: 200, type: SessionAttendeesUpdatedDto })
    @ApiResponse({ status: 400, description: 'The session must retain at least one group member.' })
    @ApiResponse({ status: 403, description: 'Only the organizer or the group owner may change who is invited (ADR-0019).' })
    updateSessionAttendees(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Body() body: UpdateSessionAttendeesBody,
    ) {
        return this.sessionsService.updateSessionAttendees(request.user.userId, sessionId, body)
    }

    @UseGuards(RateLimitGuard)
    @Patch(':sessionId/invites')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Invite one person to an editable session, or take them off it' })
    @ApiResponse({ status: 200, type: MeetWithAttendeesAndGames, description: 'The night as it is stored now.' })
    @ApiResponse({ status: 400, description: 'The person is not in the group, played a game, or is the only one left.' })
    @ApiResponse({ status: 403, description: 'Only the organizer or the group owner may change who is invited (ADR-0019).' })
    @ApiResponse({ status: 409, description: 'The night was started, finished or cancelled meanwhile.' })
    changeSessionInvite(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Body() body: ChangeSessionInviteBody,
    ) {
        return this.sessionsService.changeSessionInvite(request.user.userId, sessionId, body)
    }

    @UseGuards(RateLimitGuard)
    @Patch(':sessionId/shortlist')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({
        summary: 'Replace the planned games of an editable session',
        description: 'Replaced by the route for changes: a list read earlier erases what others proposed since (#459).',
        deprecated: true,
    })
    @ApiResponse({ status: 200, type: SessionShortlistUpdatedDto })
    @ApiResponse({ status: 400, description: 'The planned games must be owned by at least one group member.' })
    @ApiResponse({ status: 403, description: 'Only the organizer or the group owner may replace the shortlist (ADR-0019).' })
    updateSessionShortlist(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Body() body: UpdateSessionShortlistBody,
    ) {
        return this.sessionsService.updateSessionShortlist(request.user.userId, sessionId, body)
    }

    @UseGuards(RateLimitGuard)
    @Patch(':sessionId/shortlist/games')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Add games to the shortlist of an editable session, or take them off it' })
    @ApiResponse({ status: 200, type: MeetWithAttendeesAndGames, description: 'The night as it is stored now.' })
    @ApiResponse({ status: 400, description: 'Games added must be owned by at least one group member.' })
    @ApiResponse({ status: 403, description: 'Only the organizer or the group owner may edit the shortlist (ADR-0019).' })
    @ApiResponse({ status: 409, description: 'The night was started, finished or cancelled meanwhile.' })
    changeSessionShortlist(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Body() body: ChangeShortlistBody,
    ) {
        return this.sessionsService.changeSessionShortlist(request.user.userId, sessionId, body)
    }

    @UseGuards(RateLimitGuard)
    @Post(':sessionId/shortlist/:gameId')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Add one game to the shortlist, with the caller’s vote' })
    @ApiResponse({ status: 201, type: SessionGameProposedDto })
    @ApiResponse({ status: 400, description: 'The game must be owned by at least one group member, and the night still open.' })
    @ApiResponse({ status: 403, description: 'Only people coming to the game night may add games (ADR-0019).' })
    proposeSessionGame(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
    ) {
        return this.sessionsService.proposeSessionGame(request.user.userId, sessionId, gameId)
    }

    @UseGuards(RateLimitGuard)
    @Put(':sessionId/votes/:gameId')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Vote for a shortlisted game: the caller would play it on the night' })
    @ApiResponse({ status: 200, type: SessionGameVotesUpdatedDto })
    @ApiResponse({ status: 400, description: 'Only shortlisted games of an open night can be voted for.' })
    @ApiResponse({ status: 403, description: 'Only people coming to the game night may vote (ADR-0019).' })
    voteForSessionGame(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
    ) {
        return this.sessionsService.setSessionGameVote(request.user.userId, sessionId, gameId, true)
    }

    @UseGuards(RateLimitGuard)
    @Delete(':sessionId/votes/:gameId')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Take back the caller’s vote for a shortlisted game' })
    @ApiResponse({ status: 200, type: SessionGameVotesUpdatedDto })
    @ApiResponse({ status: 403, description: 'Only people coming to the game night may vote (ADR-0019).' })
    removeVoteForSessionGame(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
    ) {
        return this.sessionsService.setSessionGameVote(request.user.userId, sessionId, gameId, false)
    }

    @UseGuards(RateLimitGuard)
    @Put(':sessionId/games/:gameId/not-owned')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Say a played game is nobody’s in the group (a café’s, a borrowed one): the night stops asking who owns it' })
    @ApiResponse({ status: 200, type: SessionNotOwnedGamesUpdatedDto })
    @ApiResponse({ status: 400, description: 'Only games played on a finished night.' })
    @ApiResponse({ status: 403, description: 'Only people who were at the night may answer (ADR-0019).' })
    markSessionGameNotOwned(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
    ) {
        return this.sessionsService.setSessionGameNotOwned(request.user.userId, sessionId, gameId, true)
    }

    @UseGuards(RateLimitGuard)
    @Delete(':sessionId/games/:gameId/not-owned')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Take back "nobody’s in the group" for a played game: the night asks who owns it again' })
    @ApiResponse({ status: 200, type: SessionNotOwnedGamesUpdatedDto })
    @ApiResponse({ status: 400, description: 'Only games played on a finished night.' })
    @ApiResponse({ status: 403, description: 'Only people who were at the night may answer (ADR-0019).' })
    unmarkSessionGameNotOwned(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
    ) {
        return this.sessionsService.setSessionGameNotOwned(request.user.userId, sessionId, gameId, false)
    }

    @UseGuards(RateLimitGuard)
    @Put(':sessionId/games/:gameId/bringer')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Say who brings a shortlisted game: yourself, or (organizer) a group person who owns it' })
    @ApiResponse({ status: 200, type: SessionGameBringersUpdatedDto })
    @ApiResponse({ status: 400, description: 'The bringer must own the game and be coming, and the game be on the shortlist.' })
    @ApiResponse({ status: 403, description: 'Only people coming may bring games; only the organizer may name someone else.' })
    setSessionGameBringer(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
        @Body() body: SetSessionGameBringerBody,
    ) {
        return this.sessionsService.setSessionGameBringer(request.user.userId, sessionId, gameId, body)
    }

    @UseGuards(RateLimitGuard)
    @Delete(':sessionId/games/:gameId/bringer')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Clear who brings a shortlisted game (the bringer or the organizer)' })
    @ApiResponse({ status: 200, type: SessionGameBringersUpdatedDto })
    clearSessionGameBringer(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
    ) {
        return this.sessionsService.setSessionGameBringer(request.user.userId, sessionId, gameId, null)
    }

    @UseGuards(RateLimitGuard)
    @Patch(':sessionId/played-games')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({
        summary: 'Replace the games actually played in an editable session',
        description: 'Replaced by the routes for one game: a list read earlier erases what others recorded since (#459).',
        deprecated: true,
    })
    @ApiResponse({ status: 200, type: SessionPlayedGamesUpdatedDto })
    @ApiResponse({ status: 400, description: 'Every played game must be owned by at least one group member.' })
    @ApiResponse({ status: 403, description: 'Only people coming to the game night may record games played (ADR-0019).' })
    updateSessionPlayedGames(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Body() body: UpdateSessionPlayedGamesBody,
    ) {
        return this.sessionsService.updateSessionPlayedGames(request.user.userId, sessionId, body)
    }

    @UseGuards(RateLimitGuard)
    @Put(':sessionId/played-games/:gameId')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Mark one game as played; one already played keeps its players and results' })
    @ApiResponse({ status: 200, type: MeetWithAttendeesAndGames, description: 'The night as it is stored now.' })
    @ApiResponse({ status: 400, description: 'The game must be owned by someone in the group, and its players invited.' })
    @ApiResponse({ status: 403, description: 'Only people coming to the game night may record games played (ADR-0019).' })
    @ApiResponse({ status: 409, description: 'The night changed meanwhile, or its plays are kept one by one (use the recording).' })
    markPlayedGame(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
        @Body() body: MarkPlayedGameBody,
    ) {
        return this.sessionsService.markPlayedGame(request.user.userId, sessionId, gameId, body)
    }

    @UseGuards(RateLimitGuard)
    @Delete(':sessionId/played-games/:gameId')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Take one game out of the played games, with its players and results' })
    @ApiResponse({ status: 200, type: MeetWithAttendeesAndGames, description: 'The night as it is stored now.' })
    @ApiResponse({ status: 403, description: 'Only people coming to the game night may record games played (ADR-0019).' })
    @ApiResponse({ status: 409, description: 'The night changed meanwhile, or its plays are kept one by one (use the recording).' })
    unmarkPlayedGame(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
    ) {
        return this.sessionsService.unmarkPlayedGame(request.user.userId, sessionId, gameId)
    }

    @UseGuards(RateLimitGuard)
    @Patch(':sessionId/played-games/:gameId/players')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Add one player to a played game, or take them out with their result' })
    @ApiResponse({ status: 200, type: MeetWithAttendeesAndGames, description: 'The night as it is stored now.' })
    @ApiResponse({ status: 400, description: 'The player is not invited, or is the only one left in the game.' })
    @ApiResponse({ status: 403, description: 'Only people coming to the game night may record games played (ADR-0019).' })
    @ApiResponse({ status: 409, description: 'The night changed meanwhile, or its plays are kept one by one (use the recording).' })
    changeGamePlayer(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
        @Body() body: ChangeGamePlayerBody,
    ) {
        return this.sessionsService.changeGamePlayer(request.user.userId, sessionId, gameId, body)
    }

    @UseGuards(RateLimitGuard)
    @Patch(':sessionId/rsvp')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Respond to the current user’s session invitation' })
    @ApiResponse({ status: 200, type: SessionRsvpUpdatedDto })
    @ApiResponse({ status: 403, description: 'The current user is not invited to this session.' })
    updateSessionRsvp(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Body() body: UpdateSessionRsvpBody,
    ) {
        return this.sessionsService.updateSessionRsvp(request.user.userId, sessionId, body)
    }

    @UseGuards(RateLimitGuard)
    @Patch(':sessionId/attendance')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({
        summary: 'Record which invited members actually attended a session',
        description: 'Replaced by the route for one person: a list read earlier erases what others marked since (#459).',
        deprecated: true,
    })
    @ApiResponse({ status: 200, type: SessionAttendanceUpdatedDto })
    @ApiResponse({ status: 403, description: 'Only people coming to the game night may record attendance (ADR-0019).' })
    updateSessionAttendance(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Body() body: UpdateSessionAttendanceBody,
    ) {
        return this.sessionsService.updateSessionAttendance(request.user.userId, sessionId, body)
    }

    @UseGuards(RateLimitGuard)
    @Patch(':sessionId/attendance/person')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Record whether one invited person came' })
    @ApiResponse({ status: 200, type: MeetWithAttendeesAndGames, description: 'The night as it is stored now.' })
    @ApiResponse({ status: 400, description: 'The person is not invited, or the night has not started.' })
    @ApiResponse({ status: 403, description: 'Only people coming to the game night may record attendance (ADR-0019).' })
    changeSessionAttendance(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Body() body: ChangeAttendanceBody,
    ) {
        return this.sessionsService.changeSessionAttendance(request.user.userId, sessionId, body)
    }

    @UseGuards(RateLimitGuard)
    @Patch(':sessionId/status')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Transition a session lifecycle status' })
    @ApiResponse({ status: 200, type: SessionStatusUpdatedDto })
    @ApiResponse({ status: 400, description: 'The requested lifecycle transition is invalid.' })
    updateSessionStatus(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Body() body: UpdateSessionStatusBody,
    ) {
        return this.sessionsService.updateSessionStatus(request.user.userId, sessionId, body)
    }

    @UseGuards(RateLimitGuard)
    @Put(':sessionId/games/:gameId/results')
    @RateLimit(RATE_LIMITS.editSession)
    @ApiOperation({ summary: 'Replace who won a played game, with optional scores' })
    @ApiResponse({ status: 200, type: GameResultsUpdatedDto })
    @ApiResponse({ status: 400, description: 'The game was not played, or a result names someone who did not play it.' })
    @ApiResponse({ status: 409, description: 'Its results are no longer the ones in previousResults, or its plays are kept one by one.' })
    @ApiResponse({ status: 404, description: 'Session not found or not visible to the current member.' })
    updateGameResults(
        @Req() request: { user: { userId: number } },
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
        @Body() body: UpdateGameResultsBody,
    ) {
        return this.sessionsService.updateGameResults(request.user.userId, sessionId, gameId, body)
    }
}

type CreatingRequest = IdempotentRequest & { user: { userId: number }; headers: Record<string, string | Array<string> | undefined> }

/** The request's `Idempotency-Key` (#246); a repeat is marked on the request so it is not counted again. */
function idempotencyOf(request: CreatingRequest) {
    return {
        key: readIdempotencyKey(request.headers['idempotency-key']),
        onReplay: () => {
            request.idempotentReplay = true
        },
    }
}

function IdempotencyKeyHeader() {
    return ApiHeader({
        name: IDEMPOTENCY_KEY_HEADER,
        required: false,
        schema: { type: 'string', format: 'uuid' },
        description:
            'A UUID created once per submission. Sending the same request again with the same key (within 24 hours) returns the first result instead of creating another.',
    })
}

function IdempotencyResponses(invalidBody = 'The request body is invalid.') {
    return applyDecorators(
        ApiResponse({ status: 400, description: `${invalidBody} Or the Idempotency-Key header is not a UUID (IDEMPOTENCY_KEY_INVALID).` }),
        ApiResponse({ status: 422, description: 'The Idempotency-Key was already used for a different request (IDEMPOTENCY_KEY_REUSED).' }),
    )
}
