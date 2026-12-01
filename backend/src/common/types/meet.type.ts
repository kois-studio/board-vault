import { ApiProperty } from '@nestjs/swagger'

import { GameDto } from './game.type.js'
import { UserGetDto } from './user.type.js'

export class MeetDto {
    @ApiProperty({ example: 12345 })
    id: number

    @ApiProperty({ example: 12345 })
    groupId: number

    @ApiProperty({ example: 12345 })
    createdBy: number

    @ApiProperty({ example: '2024-09-28 10:02:39' })
    meetDate: string

    @ApiProperty({ example: true })
    isConfirmed: boolean

    @ApiProperty({ example: 'completed', enum: ['scheduled', 'active', 'completed', 'cancelled'] })
    status: 'scheduled' | 'active' | 'completed' | 'cancelled'

    @ApiProperty({ example: 'UTC' })
    timezone: string

    @ApiProperty({ example: 'Tried the new co-op expansion.', required: false, nullable: true })
    notes: string | null
}

export class AccountMeetDto extends MeetDto {
    @ApiProperty({
        example: 'pending',
        enum: ['pending', 'accepted', 'declined'],
        nullable: true,
        description: "The caller's own answer; null when they are not invited.",
    })
    myRsvpStatus: 'pending' | 'accepted' | 'declined' | null

    @ApiProperty({ example: [42], description: 'Shortlisted games the caller has said they will bring to this night.' })
    gamesToBring: Array<number>
}

export class MeetGameVotesDto {
    @ApiProperty({ example: 42 })
    gameId: number

    @ApiProperty({ example: [1, 2], description: 'Accounts that would play this shortlisted game on the night, oldest vote first.' })
    accountIds: Array<number>
}

export class MeetGameBringerDto {
    @ApiProperty({ example: 42 })
    gameId: number

    @ApiProperty({ example: 1, nullable: true, description: 'The account bringing the game, when it is an account.' })
    accountId: number | null

    @ApiProperty({ example: null, nullable: true, description: 'The group person bringing the game, when the organizer named one.' })
    groupPersonId: number | null

    @ApiProperty({
        example: 'Codenames',
        nullable: true,
        description: "The title of the edition the bringer's copy is, when they said which (ADR-0025). Null: the game's own title applies.",
    })
    copyTitle: string | null

    @ApiProperty({ example: 'en', nullable: true, description: 'The language of `copyTitle`.' })
    copyTitleLanguage: string | null
}

export class MeetAttendeeStatusDto {
    @ApiProperty({ example: 12345 })
    accountId: number

    @ApiProperty({ example: 'accepted', enum: ['pending', 'accepted', 'declined'] })
    rsvpStatus: 'pending' | 'accepted' | 'declined'

    @ApiProperty({ example: 'unknown', enum: ['unknown', 'attended', 'absent'] })
    attendanceStatus: 'unknown' | 'attended' | 'absent'
}

export class MeetPlayedGameParticipantsDto {
    @ApiProperty({ example: 42 })
    gameId: number

    @ApiProperty({ example: [1, 2] })
    participantIds: Array<number>
}

export class GameResultEntryDto {
    @ApiProperty({ example: 1, nullable: true, description: 'Set for sessions recorded with accounts; null otherwise.' })
    accountId: number | null

    @ApiProperty({ example: null, nullable: true, description: 'Set for sessions recorded with group people; null otherwise.' })
    groupPersonId: number | null

    @ApiProperty({ example: true })
    isWinner: boolean

    @ApiProperty({ example: 42, nullable: true })
    score: number | null
}

export class MeetGameResultsDto {
    @ApiProperty({ example: 42 })
    gameId: number

    @ApiProperty({ type: [GameResultEntryDto], description: 'Only participants with a result; an empty list means nobody won.' })
    results: Array<GameResultEntryDto>
}

export class MeetPersonAttendeeStatusDto {
    @ApiProperty({ example: 12345 })
    groupPersonId: number

    @ApiProperty({ example: 'accepted', enum: ['pending', 'accepted', 'declined'] })
    rsvpStatus: 'pending' | 'accepted' | 'declined'

    @ApiProperty({ example: 'unknown', enum: ['unknown', 'attended', 'absent'] })
    attendanceStatus: 'unknown' | 'attended' | 'absent'
}

export class MeetWithAttendeesAndGames extends MeetDto {
    @ApiProperty({ type: [UserGetDto], description: 'The attendees of the meet.' })
    attendees: Array<UserGetDto['id']>

    @ApiProperty({ type: [MeetAttendeeStatusDto], description: 'RSVP and final attendance state for each invited member.' })
    attendeeStatuses: Array<MeetAttendeeStatusDto>

    @ApiProperty({ type: [GameDto], description: 'The games played at the meet.' })
    playedGames: Array<GameDto['id']>

    @ApiProperty({ type: [GameDto], description: 'The games planned for the meet.' })
    plannedGames: Array<GameDto['id']>

    @ApiProperty({ type: [Number], description: 'The games planned but not played in the meet.' })
    skippedGames: Array<GameDto['id']>

    @ApiProperty({ type: [MeetPlayedGameParticipantsDto], description: 'The members recorded as participants for each played game.' })
    playedGameParticipants: Array<MeetPlayedGameParticipantsDto>

    @ApiProperty({ type: [Number], description: 'GroupPerson IDs participating in this session.' })
    participants?: Array<number>

    @ApiProperty({ type: [MeetPersonAttendeeStatusDto] })
    participantStatuses?: Array<MeetPersonAttendeeStatusDto>

    @ApiProperty({ type: [MeetPlayedGameParticipantsDto] })
    playedGamePersonParticipants?: Array<MeetPlayedGameParticipantsDto>

    @ApiProperty({ type: [MeetGameResultsDto], description: 'Winners and scores of the played games that have results.' })
    gameResults: Array<MeetGameResultsDto>

    @ApiProperty({ type: [MeetGameVotesDto], description: 'Votes on shortlisted games; games without votes are left out.' })
    gameVotes: Array<MeetGameVotesDto>

    @ApiProperty({ type: [MeetGameBringerDto], description: 'Who brings each shortlisted game; games nobody has claimed are left out.' })
    gameBringers: Array<MeetGameBringerDto>

    @ApiProperty({
        type: [Number],
        example: [7],
        description:
            'Played games someone who was there said nobody in the group owns (a café’s, a borrowed one): the night stops asking who owns them (#382).',
    })
    notOwnedGameIds: Array<number>
}
