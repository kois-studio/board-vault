import { ApiProperty } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import {
    ArrayMaxSize,
    ArrayMinSize,
    ArrayUnique,
    IsArray,
    IsBoolean,
    IsIn,
    IsInt,
    IsOptional,
    IsString,
    Max,
    MaxLength,
    Min,
    ValidateIf,
    ValidateNested,
} from 'class-validator'

import { IsReadableDate } from '../validators/is-readable-date.js'

import { GameResultEntryDto, MeetGameBringerDto, MeetGameVotesDto } from './meet.type.js'

export class GameResultBody {
    @ApiProperty({
        example: 1,
        required: false,
        description: 'For sessions recorded with accounts. Send exactly one of accountId or groupPersonId.',
    })
    @IsOptional()
    @IsInt()
    @Min(1)
    accountId?: number

    @ApiProperty({ example: 10, required: false, description: 'For sessions recorded with group people.' })
    @IsOptional()
    @IsInt()
    @Min(1)
    groupPersonId?: number

    @ApiProperty({ example: true })
    @IsBoolean()
    isWinner: boolean

    @ApiProperty({ example: 42, required: false, nullable: true })
    @IsOptional()
    @IsInt()
    @Min(-1_000_000)
    @Max(1_000_000)
    score?: number | null
}

export class PlaySessionGameBody {
    @ApiProperty({
        required: false,
        enum: ['team_win', 'team_loss', 'unscored'],
        description: 'Shared outcome instead of individual results. Omit for individual or missing results.',
    })
    @ValidateIf((_, value) => value !== undefined)
    @IsIn(['team_win', 'team_loss', 'unscored'])
    outcome?: 'team_win' | 'team_loss' | 'unscored'

    @ApiProperty({ type: [GameResultBody], required: false })
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(50)
    @ValidateNested({ each: true })
    @Type(() => GameResultBody)
    results?: Array<GameResultBody>

    @ApiProperty({ example: 42 })
    @IsInt()
    @Min(1)
    gameId: number

    @ApiProperty({ example: [1, 2], required: false })
    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @ArrayMinSize(1)
    @ArrayMaxSize(50)
    @IsInt({ each: true })
    @Min(1, { each: true })
    participantIds?: Array<number>

    @ApiProperty({ example: [10, 11], required: false, description: 'GroupPerson IDs when the session uses group-scoped participants.' })
    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @ArrayMinSize(1)
    @ArrayMaxSize(50)
    @IsInt({ each: true })
    @Min(1, { each: true })
    participantPersonIds?: Array<number>
}

export class CreatePlaySessionBody {
    @ApiProperty({ example: 7 })
    @IsInt()
    @Min(1)
    groupId: number

    @ApiProperty({ example: '2026-08-16T19:30:00.000Z' })
    @IsReadableDate()
    sessionDate: string

    @ApiProperty({ example: 'Europe/Madrid' })
    @IsString()
    @MaxLength(64)
    timezone: string

    @ApiProperty({ example: 'Tried the new co-op expansion.', required: false })
    @IsOptional()
    @IsString()
    @MaxLength(1000)
    notes?: string

    @ApiProperty({ example: [1, 2], required: false })
    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @ArrayMinSize(1)
    @ArrayMaxSize(50)
    @IsInt({ each: true })
    @Min(1, { each: true })
    attendeeIds?: Array<number>

    @ApiProperty({ example: [10, 11], required: false, description: 'GroupPerson IDs invited to the session.' })
    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @ArrayMinSize(1)
    @ArrayMaxSize(50)
    @IsInt({ each: true })
    @Min(1, { each: true })
    groupPersonIds?: Array<number>

    @ApiProperty({ type: [PlaySessionGameBody] })
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(100)
    @ValidateNested({ each: true })
    @Type(() => PlaySessionGameBody)
    games: Array<PlaySessionGameBody>
}

export class SessionCreatedDto {
    @ApiProperty({ example: 12345 })
    sessionId: number

    @ApiProperty({ example: 'completed' })
    status: 'completed'
}

export class CreateScheduledSessionBody {
    @ApiProperty({ example: 7 })
    @IsInt()
    @Min(1)
    groupId: number

    @ApiProperty({ example: '2026-08-21T19:30:00.000Z' })
    @IsReadableDate()
    sessionDate: string

    @ApiProperty({ example: 'Europe/Madrid' })
    @IsString()
    @MaxLength(64)
    timezone: string

    @ApiProperty({ example: 'Bring the new co-op expansion.', required: false })
    @IsOptional()
    @IsString()
    @MaxLength(1000)
    notes?: string

    @ApiProperty({ example: [1, 2], required: false, description: 'Selected group members attending the session.' })
    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @ArrayMinSize(1)
    @ArrayMaxSize(50)
    @IsInt({ each: true })
    @Min(1, { each: true })
    attendeeIds?: Array<number>

    @ApiProperty({ example: [10, 11], required: false, description: 'Selected group people attending the session.' })
    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @ArrayMinSize(1)
    @ArrayMaxSize(50)
    @IsInt({ each: true })
    @Min(1, { each: true })
    groupPersonIds?: Array<number>

    @ApiProperty({ example: [42, 84], required: false })
    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @ArrayMaxSize(100)
    @IsInt({ each: true })
    @Min(1, { each: true })
    plannedGameIds?: Array<number>
}

export class ScheduledSessionCreatedDto {
    @ApiProperty({ example: 12345 })
    sessionId: number

    @ApiProperty({ example: 'scheduled' })
    status: 'scheduled'
}

export class UpdateSessionStatusBody {
    @ApiProperty({
        example: 'active',
        enum: ['active', 'completed', 'cancelled'],
        description: 'Starting or finishing a session dated in the future moves its date to now.',
    })
    @IsIn(['active', 'completed', 'cancelled'])
    status: 'active' | 'completed' | 'cancelled'

    @ApiProperty({
        required: false,
        example: false,
        description: 'Finishing with no game marked as played is refused unless this is true: the organizer confirmed nothing was played.',
    })
    @IsOptional()
    @IsBoolean()
    noGamesPlayed?: boolean
}

export class UpdateSessionAttendeesBody {
    @ApiProperty({ example: [1, 2], required: false })
    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @ArrayMaxSize(50)
    @ArrayMinSize(1)
    @IsInt({ each: true })
    @Min(1, { each: true })
    attendeeIds?: Array<number>

    @ApiProperty({ example: [10, 11], required: false })
    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @ArrayMaxSize(50)
    @ArrayMinSize(1)
    @IsInt({ each: true })
    @Min(1, { each: true })
    groupPersonIds?: Array<number>
}

export class ChangeSessionInviteBody {
    @ApiProperty({ example: 1, required: false, description: 'A member account. Send exactly one of accountId or groupPersonId.' })
    @IsOptional()
    @IsInt()
    @Min(1)
    accountId?: number

    @ApiProperty({ example: 10, required: false, description: 'A group person.' })
    @IsOptional()
    @IsInt()
    @Min(1)
    groupPersonId?: number

    @ApiProperty({ example: true, description: 'True to invite them, false to take them off the night.' })
    @IsBoolean()
    invited: boolean
}

export class SessionStatusUpdatedDto {
    @ApiProperty({ example: 12345 })
    sessionId: number

    @ApiProperty({ example: 'active', enum: ['scheduled', 'active', 'completed', 'cancelled'] })
    status: 'scheduled' | 'active' | 'completed' | 'cancelled'

    @ApiProperty({ example: '2026-08-21T19:30:00.000Z', description: 'The session date, moved to now if it was in the future.' })
    sessionDate: string
}

export class SessionAttendeesUpdatedDto {
    @ApiProperty({ example: 12345 })
    sessionId: number

    @ApiProperty({ example: [1, 2] })
    attendeeIds: Array<number>

    @ApiProperty({ example: [10, 11], required: false })
    groupPersonIds?: Array<number>
}

export class UpdateSessionShortlistBody {
    @ApiProperty({
        example: [42, 84],
        description: 'Games the group wants to consider for this session. Use an empty array to clear the shortlist.',
    })
    @IsArray()
    @ArrayUnique()
    @ArrayMaxSize(100)
    @IsInt({ each: true })
    @Min(1, { each: true })
    plannedGameIds: Array<number>
}

export class ChangeShortlistBody {
    @ApiProperty({ example: [42], description: 'Games to add; those already on the night stay as they are.' })
    @IsArray()
    @ArrayUnique()
    @ArrayMaxSize(100)
    @IsInt({ each: true })
    @Min(1, { each: true })
    addGameIds: Array<number>

    @ApiProperty({ example: [84], description: 'Shortlisted games to take off, with their votes.' })
    @IsArray()
    @ArrayUnique()
    @ArrayMaxSize(100)
    @IsInt({ each: true })
    @Min(1, { each: true })
    removeGameIds: Array<number>
}

export class SessionShortlistUpdatedDto {
    @ApiProperty({ example: 12 })
    sessionId: number

    @ApiProperty({ example: [42, 84] })
    plannedGameIds: Array<number>
}

export class SessionGameProposedDto {
    @ApiProperty({ example: 12 })
    sessionId: number

    @ApiProperty({ example: [42, 84] })
    plannedGameIds: Array<number>

    @ApiProperty({ type: [MeetGameVotesDto] })
    gameVotes: Array<MeetGameVotesDto>
}

export class SessionGameVotesUpdatedDto {
    @ApiProperty({ example: 12 })
    sessionId: number

    @ApiProperty({ type: [MeetGameVotesDto] })
    gameVotes: Array<MeetGameVotesDto>
}

export class SessionNotOwnedGamesUpdatedDto {
    @ApiProperty({ example: 12 })
    sessionId: number

    @ApiProperty({ type: [Number], example: [7], description: 'Played games the night no longer asks an owner for (#382).' })
    notOwnedGameIds: Array<number>
}

export class SetSessionGameBringerBody {
    @ApiProperty({
        example: 31,
        required: false,
        description: 'A group person who owns the game and is coming; only the organizer can name one. Leave out to bring it yourself.',
    })
    @IsOptional()
    @IsInt()
    @Min(1)
    groupPersonId?: number
}

export class SessionGameBringersUpdatedDto {
    @ApiProperty({ example: 12 })
    sessionId: number

    @ApiProperty({ type: [MeetGameBringerDto] })
    gameBringers: Array<MeetGameBringerDto>
}

export class UpdateSessionPlayedGamesBody {
    @ApiProperty({
        example: [42, 84],
        description: 'Games actually played. Use an empty array to record that none of the tracked games were played.',
    })
    @IsArray()
    @ArrayUnique()
    @ArrayMaxSize(100)
    @IsInt({ each: true })
    @Min(1, { each: true })
    playedGameIds: Array<number>

    @ApiProperty({
        type: [PlaySessionGameBody],
        required: false,
        description:
            'Optional per-game participants. Older clients may omit this and record only the games played. On a session with both accounts and group people, a list left out of a game (participantIds or participantPersonIds) keeps what is recorded.',
    })
    @IsOptional()
    @IsArray()
    @ArrayUnique((game: PlaySessionGameBody) => game.gameId)
    @ArrayMaxSize(100)
    @ValidateNested({ each: true })
    @Type(() => PlaySessionGameBody)
    games?: Array<PlaySessionGameBody>
}

export class MarkPlayedGameBody {
    @ApiProperty({
        example: [1, 2],
        required: false,
        description: 'The accounts who played it. Send at least one player, in participantIds, participantPersonIds, or both.',
    })
    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @ArrayMaxSize(50)
    @IsInt({ each: true })
    @Min(1, { each: true })
    participantIds?: Array<number>

    @ApiProperty({ example: [10, 11], required: false, description: 'The group people who played it.' })
    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @ArrayMaxSize(50)
    @IsInt({ each: true })
    @Min(1, { each: true })
    participantPersonIds?: Array<number>
}

export class ChangeGamePlayerBody {
    @ApiProperty({ example: 1, required: false, description: 'An invited account. Send exactly one of accountId or groupPersonId.' })
    @IsOptional()
    @IsInt()
    @Min(1)
    accountId?: number

    @ApiProperty({ example: 10, required: false, description: 'An invited group person.' })
    @IsOptional()
    @IsInt()
    @Min(1)
    groupPersonId?: number

    @ApiProperty({ example: true, description: 'True when they played the game, false to take them out of it.' })
    @IsBoolean()
    played: boolean
}

export class SessionPlayedGamesUpdatedDto {
    @ApiProperty({ example: 12 })
    sessionId: number

    @ApiProperty({ example: [42, 84] })
    playedGameIds: Array<number>

    @ApiProperty({ example: [99] })
    skippedGameIds: Array<number>

    @ApiProperty({
        type: [PlaySessionGameBody],
        description: 'The accounts recorded for each played game; an empty list where only group people played.',
    })
    playedGameParticipants: Array<PlaySessionGameBody>

    @ApiProperty({
        type: [PlaySessionGameBody],
        required: false,
        description: 'The group people recorded for each played game, on a night that has any; an empty list where only accounts played.',
    })
    playedGamePersonParticipants?: Array<PlaySessionGameBody>
}

export class UpdateSessionRsvpBody {
    @ApiProperty({ example: 'accepted', enum: ['accepted', 'declined'] })
    @IsIn(['accepted', 'declined'])
    rsvpStatus: 'accepted' | 'declined'
}

export class SessionRsvpUpdatedDto {
    @ApiProperty({ example: 12 })
    sessionId: number

    @ApiProperty({ example: 'accepted', enum: ['pending', 'accepted', 'declined'] })
    rsvpStatus: 'pending' | 'accepted' | 'declined'
}

export class UpdateSessionAttendanceBody {
    @ApiProperty({
        example: [1, 2],
        required: false,
        description:
            'Invited members who actually attended the session. Use an empty array when nobody attended. Leave it out to keep what is recorded; send this list, attendedPersonIds, or both.',
    })
    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @ArrayMaxSize(50)
    @IsInt({ each: true })
    @Min(1, { each: true })
    attendedIds?: Array<number>

    @ApiProperty({
        example: [10, 11],
        required: false,
        description: 'Invited group people who actually attended the session. Leave it out to keep what is recorded.',
    })
    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @ArrayMaxSize(50)
    @IsInt({ each: true })
    @Min(1, { each: true })
    attendedPersonIds?: Array<number>
}

export class ChangeAttendanceBody {
    @ApiProperty({ example: 1, required: false, description: 'An invited account. Send exactly one of accountId or groupPersonId.' })
    @IsOptional()
    @IsInt()
    @Min(1)
    accountId?: number

    @ApiProperty({ example: 10, required: false, description: 'An invited group person.' })
    @IsOptional()
    @IsInt()
    @Min(1)
    groupPersonId?: number

    @ApiProperty({ example: true, description: 'Whether they came. Whoever played a game stays as there.' })
    @IsBoolean()
    attended: boolean
}

export class SessionAttendanceUpdatedDto {
    @ApiProperty({ example: 12 })
    sessionId: number

    @ApiProperty({ example: [1, 2] })
    attendedIds: Array<number>

    @ApiProperty({ example: [10, 11], required: false })
    attendedPersonIds?: Array<number>
}

export class UpdateGameResultsBody {
    @ApiProperty({
        type: [GameResultBody],
        description: 'The full result set for one played game. It replaces the previous one; an empty list clears it.',
    })
    @IsArray()
    @ArrayMaxSize(50)
    @ValidateNested({ each: true })
    @Type(() => GameResultBody)
    results: Array<GameResultBody>

    @ApiProperty({
        type: [GameResultBody],
        required: false,
        description: 'The results the form was opened with. When others are stored by now, nothing is saved and the answer is 409.',
    })
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(50)
    @ValidateNested({ each: true })
    @Type(() => GameResultBody)
    previousResults?: Array<GameResultBody>
}

export class GameResultsUpdatedDto {
    @ApiProperty({ example: 12 })
    sessionId: number

    @ApiProperty({ example: 42 })
    gameId: number

    @ApiProperty({ type: [GameResultEntryDto] })
    results: Array<GameResultEntryDto>
}

export class CorrectSessionBody extends CreatePlaySessionBody {
    @ApiProperty({ description: 'Revision returned when the recording was opened; stale edits receive 409.' })
    @IsInt()
    @Min(0)
    revision: number
}

export class SessionRecordingDto extends CreatePlaySessionBody {
    @ApiProperty()
    revision: number

    @ApiProperty({
        example: [4],
        type: [Number],
        required: false,
        description: 'Accounts invited to the session that declined. While it is active, attendeeIds has them only if they came after all.',
    })
    declinedAttendeeIds?: Array<number>
}

export class LiveSessionCreatedDto {
    @ApiProperty()
    sessionId: number

    @ApiProperty({ enum: ['active'] })
    status: 'active'
}

export class UpdatePlayResultsBody extends UpdateGameResultsBody {
    @ApiProperty({
        required: false,
        enum: ['team_win', 'team_loss', 'unscored'],
        description: 'Shared outcome instead of individual results. Omit for individual or missing results.',
    })
    @ValidateIf((_, value) => value !== undefined)
    @IsIn(['team_win', 'team_loss', 'unscored'])
    outcome?: 'team_win' | 'team_loss' | 'unscored'

    @ApiProperty()
    @IsInt()
    @Min(0)
    revision: number
}
