import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'

import { createOnce } from '../../../common/http/idempotency.js'
import { mapMeetDetailsResult } from '../../../common/mappers/meet-details.mapper.js'
import { parseStoredDate, toIsoDate } from '../../../common/utils/stored-date.js'
import { DatabaseService } from '../../common/database/database.service.js'
import { ActivityNotifier } from '../../core/notifications/activity-notifier.service.js'

import { mergeGames, validateRecordingGames } from './session-recording.service.js'

import type { GroupActivityEntry, GroupActivityType } from '../../../common/types/group-activity.type.js'
import type { MeetWithAttendeesAndGames } from '../../../common/types/meet.type.js'
import type {
    CreatePlaySessionBody,
    CreateScheduledSessionBody,
    ScheduledSessionCreatedDto,
    LiveSessionCreatedDto,
    SessionAttendeesUpdatedDto,
    SessionShortlistUpdatedDto,
    SessionGameProposedDto,
    SessionGameVotesUpdatedDto,
    SessionNotOwnedGamesUpdatedDto,
    SessionGameBringersUpdatedDto,
    SetSessionGameBringerBody,
    SessionPlayedGamesUpdatedDto,
    SessionStatusUpdatedDto,
    SessionCreatedDto,
    SessionRsvpUpdatedDto,
    SessionAttendanceUpdatedDto,
    UpdateSessionAttendeesBody,
    UpdateSessionShortlistBody,
    UpdateSessionPlayedGamesBody,
    MarkPlayedGameBody,
    ChangeAttendanceBody,
    ChangeGamePlayerBody,
    ChangeSessionInviteBody,
    ChangeShortlistBody,
    UpdateSessionAttendanceBody,
    UpdateSessionRsvpBody,
    UpdateSessionStatusBody,
    UpdateGameResultsBody,
    GameResultsUpdatedDto,
} from '../../../common/types/session.type.js'
import type { IdempotencyRecord } from '../../common/database/queries/idempotency.queries.js'
import type { PlayedGameChange } from '../../common/database/queries/sessions.queries.js'

const STATUS_ACTIVITY: Record<'active' | 'completed' | 'cancelled', GroupActivityType> = {
    active: 'session_started',
    completed: 'session_finished',
    cancelled: 'session_cancelled',
}

/** What joined and what left a list, in the order given. */
function listChange(before: Array<number>, after: Array<number>) {
    const was = new Set(before)
    const is = new Set(after)

    return { added: after.filter(id => !was.has(id)), removed: before.filter(id => !is.has(id)) }
}

/** The games already played whose players differ now; a game with nobody recorded before has no players. */
function gamesWithChangedPlayers(
    playedBefore: Array<number>,
    before: Array<{ gameId: number; participantIds: Array<number> }>,
    after: Array<{ gameId: number; participantIds: Array<number> }>,
): Array<number> {
    const key = (ids: Array<number>) => [...ids].sort((a, b) => a - b).join(',')
    const previous = new Map(before.map(game => [game.gameId, key(game.participantIds)]))

    return after
        .filter(game => playedBefore.includes(game.gameId) && (previous.get(game.gameId) ?? '') !== key(game.participantIds))
        .map(game => game.gameId)
}

@Injectable()
export class SessionsService {
    constructor(
        private readonly databaseService: DatabaseService,
        private readonly activityNotifier: ActivityNotifier,
    ) {}

    async getSessionDetails(actorAccountId: number, sessionId: number): Promise<MeetWithAttendeesAndGames> {
        // The votes and bringers are read with the details; they are only returned once the details show the actor may see the session (#251).
        const [result, gameVotes, gameBringers, notOwnedGameIds] = await Promise.all([
            this.databaseService.sessions.getMeetDetailsByIdForAccount(sessionId, actorAccountId),
            this.databaseService.sessions.getMeetGameVotes(sessionId),
            this.databaseService.sessions.getMeetGameBringers(sessionId),
            this.databaseService.sessions.getMeetNotOwnedGameIds(sessionId),
        ])
        const session = mapMeetDetailsResult(result)

        if (!session) {
            throw new NotFoundException(`Session with id ${sessionId} not found`)
        }

        session.gameVotes = gameVotes
        session.gameBringers = gameBringers
        session.notOwnedGameIds = notOwnedGameIds

        return session
    }

    async createCompletedSession(
        actorAccountId: number,
        body: CreatePlaySessionBody,
        idempotency: SessionIdempotency = {},
    ): Promise<SessionCreatedDto> {
        const { id: sessionId } = await createOnce(
            this.databaseService,
            { accountId: actorAccountId, idempotencyKey: idempotency.key, route: 'POST /sessions', body, onReplay: idempotency.onReplay },
            record => this.insertCompletedSession(actorAccountId, body, record),
        )

        return { sessionId, status: 'completed' }
    }

    /** Validates a recorded night and saves it, with `record` in the same transaction; answers its id. */
    private async insertCompletedSession(
        actorAccountId: number,
        body: CreatePlaySessionBody,
        record: IdempotencyRecord | undefined,
    ): Promise<number> {
        const group = await this.databaseService.groups.getGroupById(body.groupId)

        if (group.rows.length === 0) {
            throw new NotFoundException(`Group with id ${body.groupId} not found`)
        }

        const memberIds = await this.databaseService.groups.getGroupMemberIds(body.groupId)
        const memberIdSet = new Set(memberIds)

        if (!memberIdSet.has(actorAccountId)) {
            throw new ForbiddenException('You must belong to the group to create a session')
        }

        const attendeeIds = [...new Set(body.attendeeIds ?? [])]
        const groupPersonIds = [...new Set(body.groupPersonIds ?? [])]
        const usesGroupPeople = groupPersonIds.length > 0
        const usesAccounts = attendeeIds.length > 0

        if (attendeeIds.length === 0 && groupPersonIds.length === 0) {
            throw new BadRequestException('A completed session must have at least one attendee')
        }

        if (attendeeIds.some(accountId => !memberIdSet.has(accountId))) {
            throw new BadRequestException('Every attendee must belong to the selected group')
        }

        if (usesGroupPeople) {
            const people = await this.getGroupPeople(body.groupId)
            const activePeople = new Set(people.rows.filter(row => row[10] === 'member').map(row => Number(row[0])))

            if (groupPersonIds.some(groupPersonId => !activePeople.has(groupPersonId))) {
                throw new BadRequestException('Every participant must be active in the selected group')
            }
        }

        const games = body.games.map(game => ({
            gameId: game.gameId,
            participantIds: [...new Set(game.participantIds ?? [])],
        }))
        const personGames = body.games.map(game => ({
            gameId: game.gameId,
            participantIds: [...new Set(game.participantPersonIds ?? [])],
        }))

        if (usesGroupPeople && !usesAccounts && personGames.some(game => game.participantIds.length === 0)) {
            throw new BadRequestException('Every played game must have at least one participant')
        }

        if (
            usesAccounts &&
            games.some((game, index) => game.participantIds.length === 0 && (personGames[index]?.participantIds.length ?? 0) === 0)
        ) {
            throw new BadRequestException('Every played game must have at least one participant')
        }

        await validateRecordingGames(this.databaseService, body)

        const selectedAccountIds = new Set(attendeeIds)
        const selectedPersonIds = new Set(groupPersonIds)

        for (const [index, game] of games.entries()) {
            if (game.participantIds.some(participantId => !selectedAccountIds.has(participantId))) {
                throw new BadRequestException('Game participants must be selected attendees')
            }
            if (personGames[index]?.participantIds.some(participantId => !selectedPersonIds.has(participantId))) {
                throw new BadRequestException('Game participants must be selected group people')
            }
        }

        const result = await this.databaseService.sessions.createCompletedSession({
            idempotency: record,
            groupId: body.groupId,
            createdBy: actorAccountId,
            sessionDate: body.sessionDate,
            timezone: body.timezone,
            notes: body.notes,
            attendeeIds,
            groupPersonIds: usesGroupPeople ? groupPersonIds : undefined,
            games: mergeGames(games),
            personGames: usesGroupPeople ? mergeGames(personGames) : undefined,
            plays: body.games,
            activity: { groupId: body.groupId, actorAccountId, type: 'session_recorded' },
        })

        return Number(result.lastInsertRowid)
    }

    async createScheduledSession(
        actorAccountId: number,
        body: CreateScheduledSessionBody,
        live = false,
        idempotency: SessionIdempotency = {},
    ): Promise<ScheduledSessionCreatedDto | LiveSessionCreatedDto> {
        const { id: sessionId, completes } = await createOnce(
            this.databaseService,
            {
                accountId: actorAccountId,
                idempotencyKey: idempotency.key,
                route: live ? 'POST /sessions/live' : 'POST /sessions/scheduled',
                body,
                onReplay: idempotency.onReplay,
            },
            record => this.insertScheduledSession(actorAccountId, body, live, record),
        )

        // Only one request with an Idempotency-Key tells people: the first one past the write, or the retry of one
        // that timed out after it committed.
        if (!completes) return { sessionId, status: live ? 'active' : 'scheduled' }

        if (live) await this.activityNotifier.sessionChanged(sessionId, actorAccountId, 'active')
        else await this.activityNotifier.sessionPlanned(sessionId, actorAccountId)

        return {
            sessionId,
            status: live ? 'active' : 'scheduled',
        }
    }

    /** Validates a planned or live night and saves it, with `record` in the same transaction; answers its id. */
    private async insertScheduledSession(
        actorAccountId: number,
        body: CreateScheduledSessionBody,
        live: boolean,
        record: IdempotencyRecord | undefined,
    ): Promise<number> {
        const group = await this.databaseService.groups.getGroupById(body.groupId)

        if (group.rows.length === 0) {
            throw new NotFoundException(`Group with id ${body.groupId} not found`)
        }

        const memberIds = await this.databaseService.groups.getGroupMemberIds(body.groupId)

        if (!memberIds.includes(actorAccountId)) {
            throw new ForbiddenException('You must belong to the group to schedule a session')
        }

        const attendeeIds = [...new Set(body.attendeeIds ?? [])]
        const groupPersonIds = [...new Set(body.groupPersonIds ?? [])]
        const usesGroupPeople = groupPersonIds.length > 0
        const selectedAccountIds = attendeeIds.length > 0 ? attendeeIds : usesGroupPeople ? [] : memberIds

        if (selectedAccountIds.length === 0 && groupPersonIds.length === 0) {
            throw new BadRequestException('A scheduled session must have at least one attendee')
        }

        if (selectedAccountIds.some(accountId => !memberIds.includes(accountId))) {
            throw new BadRequestException('Every attendee must belong to the selected group')
        }

        if (usesGroupPeople) {
            const people = await this.getGroupPeople(body.groupId)
            const activePeople = new Set(people.rows.filter(row => row[10] === 'member').map(row => Number(row[0])))

            if (groupPersonIds.some(groupPersonId => !activePeople.has(groupPersonId))) {
                throw new BadRequestException('Every participant must be active in the selected group')
            }
        }

        const plannedGameIds = [...new Set(body.plannedGameIds ?? [])]
        const availableGameIds = plannedGameIds.length > 0 ? await this.gameIdsOnOffer(body.groupId, groupPersonIds) : new Set<number>()

        if (plannedGameIds.some(gameId => !availableGameIds.has(gameId))) {
            throw new BadRequestException('Every planned game must be owned by at least one group member')
        }

        const result = await this.databaseService.sessions.createScheduledSession({
            idempotency: record,
            groupId: body.groupId,
            createdBy: actorAccountId,
            sessionDate: live ? new Date().toISOString() : body.sessionDate,
            ...(live ? { status: 'active' as const } : {}),
            timezone: body.timezone,
            notes: body.notes,
            attendeeIds: selectedAccountIds,
            groupPersonIds: usesGroupPeople ? groupPersonIds : undefined,
            plannedGameIds,
            activity: { groupId: body.groupId, actorAccountId, type: live ? 'session_started' : 'session_planned' },
        })

        return Number(result.lastInsertRowid)
    }

    async updateSessionStatus(actorAccountId: number, sessionId: number, body: UpdateSessionStatusBody): Promise<SessionStatusUpdatedDto> {
        // Anyone playing can start or finish the night; cancelling it is the organizer's call.
        const sessionRow =
            body.status === 'cancelled'
                ? await this.requireSessionRole(
                      sessionId,
                      actorAccountId,
                      'organizer',
                      'Only the organizer or the group owner can cancel a game night',
                  )
                : await this.requireSessionRole(
                      sessionId,
                      actorAccountId,
                      'player',
                      'Only people coming to the game night can start or finish it',
                  )

        const currentStatus = String(sessionRow[5] ?? 'completed') as SessionStatusUpdatedDto['status']
        const allowedTransitions: Record<SessionStatusUpdatedDto['status'], Array<UpdateSessionStatusBody['status']>> = {
            scheduled: ['active', 'cancelled'],
            active: ['completed', 'cancelled'],
            completed: [],
            cancelled: [],
        }

        if (!allowedTransitions[currentStatus].includes(body.status)) {
            throw new BadRequestException(`Cannot change a ${currentStatus} session to ${body.status}`)
        }

        if (body.status === 'completed' && !body.noGamesPlayed) {
            const played = await this.databaseService.sessions.countPlayedMeetGames(sessionId)

            if (Number(played.rows[0]?.['played'] ?? 0) === 0) {
                throw new BadRequestException('No game is marked as played. Mark what you played, or confirm that nothing was played.')
            }
        }

        // A night started or finished before its date was played now, so History keeps it in order (#94).
        const sessionDate = toIsoDate(String(sessionRow[3]))
        const now = new Date()
        const movedDate = body.status !== 'cancelled' && parseStoredDate(sessionDate) > now.getTime() ? now.toISOString() : undefined

        const result = await this.databaseService.sessions.updateMeetStatus(sessionId, currentStatus, body.status, movedDate, {
            groupId: Number(sessionRow[1]),
            actorAccountId,
            type: STATUS_ACTIVITY[body.status],
            meetId: sessionId,
        })

        if (result.rowsAffected !== 1) {
            throw new NotFoundException(`Session with id ${sessionId} not found`)
        }

        if (body.status !== 'cancelled') {
            await this.databaseService.sessions.markPlayersAttended(sessionId)
        }

        await this.activityNotifier.sessionChanged(sessionId, actorAccountId, body.status)

        return { sessionId, status: body.status, sessionDate: movedDate ?? sessionDate }
    }

    async updateSessionAttendees(
        actorAccountId: number,
        sessionId: number,
        body: UpdateSessionAttendeesBody,
    ): Promise<SessionAttendeesUpdatedDto> {
        const sessionRow = await this.requireSessionRole(
            sessionId,
            actorAccountId,
            'organizer',
            'Only the organizer or the group owner can change who is invited',
        )

        if (!body.attendeeIds?.length && !body.groupPersonIds?.length) {
            throw new BadRequestException('A session must retain at least one attendee')
        }

        const status = String(sessionRow[5] ?? 'completed') as SessionStatusUpdatedDto['status']

        if (status !== 'scheduled' && status !== 'active') {
            throw new BadRequestException(`Cannot edit attendees on a ${status} session`)
        }

        // A list left out stays as it is: a night can have both accounts and group people (#460).
        const existingAccountIds = await this.databaseService.sessions.getMeetAttendeeIds(sessionId)
        const existingPersonIds = await this.getMeetPersonIds(sessionId)
        const attendeeIds = [...new Set(body.attendeeIds ?? existingAccountIds)]
        const groupPersonIds = [...new Set(body.groupPersonIds ?? existingPersonIds)]

        const groupId = Number(sessionRow[1])
        const memberIds = await this.databaseService.groups.getGroupMemberIds(groupId)

        if (body.attendeeIds?.some(accountId => !memberIds.includes(accountId))) {
            throw new BadRequestException('Every attendee must belong to the session group')
        }

        const people = groupPersonIds.length > 0 ? await this.getGroupPeople(groupId) : { rows: [] }
        const activePeople = new Set(people.rows.filter(row => row[10] === 'member').map(row => Number(row[0])))

        // Someone already in the session may stay after leaving the group; only current members can be added.
        if (groupPersonIds.some(groupPersonId => !activePeople.has(groupPersonId) && !existingPersonIds.includes(groupPersonId))) {
            throw new BadRequestException('Every participant must be active in the session group')
        }

        const nextAttendeeIds = new Set(attendeeIds)
        const nextPersonIds = new Set(groupPersonIds)
        const playedAccountParticipants = await this.databaseService.sessions.getMeetPlayedGameParticipants(sessionId)
        const playedPersonParticipants = await this.getMeetPlayedGameParticipants(sessionId)

        if (playedAccountParticipants.some(game => game.participantIds.some(participantId => !nextAttendeeIds.has(participantId)))) {
            throw new BadRequestException('A member who played a recorded game cannot be removed from the session attendees')
        }
        if (playedPersonParticipants.some(game => game.participantIds.some(participantId => !nextPersonIds.has(participantId)))) {
            throw new BadRequestException('A member who played a recorded game cannot be removed from the session attendees')
        }

        const replacesAccounts = body.attendeeIds !== undefined
        const replacesPeople = body.groupPersonIds !== undefined
        const accounts = listChange(existingAccountIds, attendeeIds)
        const invitedPeople = listChange(existingPersonIds, groupPersonIds)
        const changed = [accounts.added, accounts.removed, invitedPeople.added, invitedPeople.removed].some(ids => ids.length > 0)
        // One entry for the whole change, written with the last of its two steps (ADR-0020).
        const activity: GroupActivityEntry | undefined = changed
            ? {
                  groupId,
                  actorAccountId,
                  type: 'session_invites_changed',
                  meetId: sessionId,
                  data: {
                      addedAccountIds: accounts.added,
                      removedAccountIds: accounts.removed,
                      addedPersonIds: invitedPeople.added,
                      removedPersonIds: invitedPeople.removed,
                  },
              }
            : undefined

        const accountApplied = replacesAccounts
            ? await this.databaseService.sessions.replaceMeetAttendees(
                  sessionId,
                  attendeeIds,
                  status,
                  replacesPeople ? undefined : activity,
              )
            : true
        const personApplied = replacesPeople
            ? await this.databaseService.sessions.replaceMeetPersonAttendees(sessionId, groupPersonIds, status, activity)
            : true

        if (accountApplied === false || personApplied === false) {
            throw new ConflictException('The session changed while attendees were being updated. Reload and try again.')
        }
        // Whoever is no longer invited no longer votes or brings games.
        await this.databaseService.sessions.forgetWhoIsNotComing(sessionId)
        return { sessionId, attendeeIds, groupPersonIds: groupPersonIds.length > 0 ? groupPersonIds : undefined }
    }

    /** Invites one person or takes them off, then answers the night as stored; everyone else stays (#459, #460). */
    async changeSessionInvite(
        actorAccountId: number,
        sessionId: number,
        body: ChangeSessionInviteBody,
    ): Promise<MeetWithAttendeesAndGames> {
        const { accountId, groupPersonId, invited } = body

        if ((accountId === undefined) === (groupPersonId === undefined)) {
            throw new BadRequestException('Name exactly one of accountId or groupPersonId')
        }
        const sessionRow = await this.requireSessionRole(
            sessionId,
            actorAccountId,
            'organizer',
            'Only the organizer or the group owner can change who is invited',
        )
        const status = String(sessionRow[5] ?? 'completed') as SessionStatusUpdatedDto['status']

        if (status !== 'scheduled' && status !== 'active') {
            throw new BadRequestException(`Cannot edit attendees on a ${status} session`)
        }
        const groupId = Number(sessionRow[1])

        // Someone who left the group can be taken off, not invited.
        if (invited && accountId !== undefined && !(await this.databaseService.groups.getGroupMemberIds(groupId)).includes(accountId)) {
            throw new BadRequestException('Every attendee must belong to the session group')
        }
        if (invited && groupPersonId !== undefined) {
            const { rows } = await this.getGroupPeople(groupId)

            if (!rows.some(row => row[10] === 'member' && Number(row[0]) === groupPersonId)) {
                throw new BadRequestException('Every participant must be active in the session group')
            }
        }

        const changedIds = (id: number | undefined, when: boolean) => (id !== undefined && when ? [id] : [])
        const outcome = await this.databaseService.sessions.changeInvite(
            sessionId,
            status,
            accountId === undefined ? { groupPersonId: groupPersonId as number } : { accountId },
            invited,
            {
                groupId,
                actorAccountId,
                type: 'session_invites_changed',
                meetId: sessionId,
                data: {
                    addedAccountIds: changedIds(accountId, invited),
                    removedAccountIds: changedIds(accountId, !invited),
                    addedPersonIds: changedIds(groupPersonId, invited),
                    removedPersonIds: changedIds(groupPersonId, !invited),
                },
            },
        )

        if (outcome === 'conflict') {
            throw new ConflictException('The session changed while attendees were being updated. Reload and try again.')
        }
        if (outcome === 'played') {
            throw new BadRequestException('A member who played a recorded game cannot be removed from the session attendees')
        }
        if (outcome === 'last-person') {
            throw new BadRequestException('A session must retain at least one attendee')
        }

        return this.getSessionDetails(actorAccountId, sessionId)
    }

    async updateSessionShortlist(
        actorAccountId: number,
        sessionId: number,
        body: UpdateSessionShortlistBody,
    ): Promise<SessionShortlistUpdatedDto> {
        const sessionRow = await this.requireSessionRole(
            sessionId,
            actorAccountId,
            'organizer',
            'Only the organizer or the group owner can change the shortlist',
        )

        const status = String(sessionRow[5] ?? 'completed') as SessionStatusUpdatedDto['status']

        if (status !== 'scheduled' && status !== 'active') {
            throw new BadRequestException(`Cannot edit the shortlist on a ${status} session`)
        }

        const groupId = Number(sessionRow[1])
        const personIds = await this.getMeetPersonIds(sessionId)
        const availableGameIds = await this.gameIdsOnOffer(groupId, personIds)
        const plannedGameIds = [...new Set(body.plannedGameIds)]

        if (await this.addsUnavailableGame(sessionId, plannedGameIds, availableGameIds)) {
            throw new BadRequestException('Every planned game must be owned by at least one group member')
        }

        const shortlist = listChange(await this.databaseService.sessions.getMeetPlannedGameIds(sessionId), plannedGameIds)
        const applied = await this.databaseService.sessions.replaceMeetPlannedGames(
            sessionId,
            plannedGameIds,
            status,
            shortlist.added.length > 0 || shortlist.removed.length > 0
                ? {
                      groupId,
                      actorAccountId,
                      type: 'session_shortlist_changed',
                      meetId: sessionId,
                      data: { addedGameIds: shortlist.added, removedGameIds: shortlist.removed },
                  }
                : undefined,
        )

        if (applied === false) {
            throw new ConflictException('The session changed while the shortlist was being updated. Reload and try again.')
        }
        await this.databaseService.sessions.deleteMeetGameVotesOffShortlist(sessionId)
        return { sessionId, plannedGameIds }
    }

    /** Adds and takes off shortlisted games, then answers the night as stored; what others proposed meanwhile stays (#459). */
    async changeSessionShortlist(actorAccountId: number, sessionId: number, body: ChangeShortlistBody): Promise<MeetWithAttendeesAndGames> {
        const { addGameIds, removeGameIds } = body
        const sessionRow = await this.requireSessionRole(
            sessionId,
            actorAccountId,
            'organizer',
            'Only the organizer or the group owner can change the shortlist',
        )
        const status = String(sessionRow[5] ?? 'completed') as SessionStatusUpdatedDto['status']

        if (status !== 'scheduled' && status !== 'active') {
            throw new BadRequestException(`Cannot edit the shortlist on a ${status} session`)
        }
        if (addGameIds.some(gameId => removeGameIds.includes(gameId))) {
            throw new BadRequestException('A game cannot be added and taken off at once')
        }
        const groupId = Number(sessionRow[1])

        if (
            addGameIds.length > 0 &&
            (await this.addsUnavailableGame(
                sessionId,
                addGameIds,
                await this.gameIdsOnOffer(groupId, await this.getMeetPersonIds(sessionId)),
            ))
        ) {
            throw new BadRequestException('Every planned game must be owned by at least one group member')
        }

        const outcome = await this.databaseService.sessions.changeMeetPlannedGames(
            sessionId,
            status,
            { addGameIds, removeGameIds },
            (addedGameIds, removedGameIds) => ({
                groupId,
                actorAccountId,
                type: 'session_shortlist_changed',
                meetId: sessionId,
                data: { addedGameIds, removedGameIds },
            }),
        )

        if (outcome === 'conflict') {
            throw new ConflictException('The session changed while the shortlist was being updated. Reload and try again.')
        }

        return this.getSessionDetails(actorAccountId, sessionId)
    }

    /**
     * Anyone coming adds a game to the shortlist, with their vote (#114, ADR-0019). The game must be
     * owned by someone in the group, like any shortlisted game; one already on the night stays as it is.
     */
    async proposeSessionGame(actorAccountId: number, sessionId: number, gameId: number): Promise<SessionGameProposedDto> {
        const sessionRow = await this.requireSessionRole(
            sessionId,
            actorAccountId,
            'player',
            'Only people coming to the game night can add games to its shortlist',
        )
        const status = String(sessionRow[5] ?? 'completed')

        if (status !== 'scheduled' && status !== 'active') {
            throw new BadRequestException(`Cannot change the shortlist of a ${status} session`)
        }

        const groupId = Number(sessionRow[1])
        const availableGameIds = await this.gameIdsOnOffer(groupId, await this.getMeetPersonIds(sessionId))

        if (!availableGameIds.has(gameId)) {
            throw new BadRequestException('Every planned game must be owned by at least one group member')
        }

        await this.databaseService.sessions.addMeetPlannedGame(sessionId, gameId, {
            groupId,
            actorAccountId,
            type: 'session_shortlist_changed',
            meetId: sessionId,
            data: { addedGameIds: [gameId], removedGameIds: [] },
        })
        await this.databaseService.sessions.addMeetGameVote(sessionId, gameId, actorAccountId)

        return {
            sessionId,
            plannedGameIds: await this.databaseService.sessions.getMeetPlannedGameIds(sessionId),
            gameVotes: await this.databaseService.sessions.getMeetGameVotes(sessionId),
        }
    }

    /** Games already on the night stay when their owner takes them off their shelf; only new ones must be available. */
    private async addsUnavailableGame(sessionId: number, gameIds: Array<number>, availableGameIds: Set<number>): Promise<boolean> {
        const unavailable = gameIds.filter(gameId => !availableGameIds.has(gameId))

        if (unavailable.length === 0) return false
        const onTheNight = new Set(await this.databaseService.sessions.getMeetGameIds(sessionId))

        return unavailable.some(gameId => !onTheNight.has(gameId))
    }

    /** Anyone coming says whether they would play a shortlisted game on the night. */
    async setSessionGameVote(
        actorAccountId: number,
        sessionId: number,
        gameId: number,
        voted: boolean,
    ): Promise<SessionGameVotesUpdatedDto> {
        const sessionRow = await this.requireSessionRole(
            sessionId,
            actorAccountId,
            'player',
            'Only people coming to the game night can vote',
        )
        const status = String(sessionRow[5] ?? 'completed')

        if (status !== 'scheduled' && status !== 'active') {
            throw new BadRequestException(`Cannot vote on a ${status} session`)
        }

        if (voted) {
            if (!(await this.databaseService.sessions.getMeetPlannedGameIds(sessionId)).includes(gameId)) {
                throw new BadRequestException('Only shortlisted games can be voted for')
            }
            await this.databaseService.sessions.addMeetGameVote(sessionId, gameId, actorAccountId)
        } else {
            await this.databaseService.sessions.removeMeetGameVote(sessionId, gameId, actorAccountId)
        }

        return { sessionId, gameVotes: await this.databaseService.sessions.getMeetGameVotes(sessionId) }
    }

    /**
     * "Nobody's in the group" for a game played on a finished night (#382): the night's page stops asking who owns
     * it, for everyone. Anyone who was there answers, or takes it back: the people who can correct what was played
     * (players, ADR-0019). One answer per game and night; taking it back clears it whoever gave it.
     */
    async setSessionGameNotOwned(
        actorAccountId: number,
        sessionId: number,
        gameId: number,
        notOwned: boolean,
    ): Promise<SessionNotOwnedGamesUpdatedDto> {
        const sessionRow = await this.requireSessionRole(
            sessionId,
            actorAccountId,
            'player',
            'Only people who were at the game night can say who owns its games',
        )
        const status = String(sessionRow[5] ?? 'completed')

        if (status !== 'completed') {
            throw new BadRequestException(`Only a finished night asks who owns its games, not a ${status} one`)
        }

        const { sessions } = this.databaseService

        if (!(await sessions.getPlayedGameIdsByMeetId(sessionId)).includes(gameId)) {
            throw new BadRequestException('Only games played on the night can be answered for')
        }

        if (notOwned) {
            await sessions.addMeetNotOwnedGame(sessionId, gameId, actorAccountId)
        } else {
            await sessions.removeMeetNotOwnedGame(sessionId, gameId)
        }

        return { sessionId, notOwnedGameIds: await sessions.getMeetNotOwnedGameIds(sessionId) }
    }

    /**
     * Who brings a shortlisted game (#115). Someone coming who owns it can say they will bring it;
     * the organizer can name a group person who owns it and is coming. The bringer or the organizer
     * can clear it. One bringer per game: a new one replaces the old.
     */
    async setSessionGameBringer(
        actorAccountId: number,
        sessionId: number,
        gameId: number,
        body: SetSessionGameBringerBody | null,
    ): Promise<SessionGameBringersUpdatedDto> {
        const sessionRow = await this.requireSessionRole(
            sessionId,
            actorAccountId,
            'player',
            'Only people coming to the game night can bring games',
        )
        const status = String(sessionRow[5] ?? 'completed')
        const isOrganizer = Number(sessionRow[2]) === actorAccountId || Number(sessionRow[8]) === 1

        if (status !== 'scheduled' && status !== 'active') {
            throw new BadRequestException(`Cannot change who brings games to a ${status} session`)
        }

        const sessions = this.databaseService.sessions
        const activity = (bringer: { accountId: number | null; groupPersonId: number | null }): GroupActivityEntry => ({
            groupId: Number(sessionRow[1]),
            actorAccountId,
            type: 'session_bringer_changed',
            meetId: sessionId,
            gameId,
            data: bringer,
        })

        if (body === null) {
            const current = (await sessions.getMeetGameBringers(sessionId)).find(bringer => bringer.gameId === gameId)

            if (current && current.accountId !== actorAccountId && !isOrganizer) {
                throw new ForbiddenException('Only the person bringing a game, or the organizer, can change it')
            }
            const nobody = { accountId: null, groupPersonId: null }

            // Clearing a game nobody brings changes nothing worth a history entry.
            await sessions.setMeetGameBringer(sessionId, gameId, nobody, current ? activity(nobody) : undefined)
        } else if (body.groupPersonId !== undefined) {
            if (!isOrganizer) {
                throw new ForbiddenException('Only the organizer or the group owner can name who brings a game')
            }
            const comingPersonIds = await sessions.getMeetComingPersonIds(sessionId)

            if (!comingPersonIds.includes(body.groupPersonId) || !(await sessions.groupPersonOwnsGame(body.groupPersonId, gameId))) {
                throw new BadRequestException('The person bringing a game must own it and be coming')
            }
            const bringer = { accountId: null, groupPersonId: body.groupPersonId }

            if (!(await sessions.setMeetGameBringer(sessionId, gameId, bringer, activity(bringer)))) {
                throw new BadRequestException('Only shortlisted games can be brought')
            }
        } else {
            if (!(await sessions.accountOwnsGame(actorAccountId, gameId, Number(sessionRow[1])))) {
                throw new BadRequestException('You can only bring a game you own')
            }
            const bringer = { accountId: actorAccountId, groupPersonId: null }

            if (!(await sessions.setMeetGameBringer(sessionId, gameId, bringer, activity(bringer)))) {
                throw new BadRequestException('Only shortlisted games can be brought')
            }
        }

        return { sessionId, gameBringers: await sessions.getMeetGameBringers(sessionId) }
    }

    async updateSessionPlayedGames(
        actorAccountId: number,
        sessionId: number,
        body: UpdateSessionPlayedGamesBody,
    ): Promise<SessionPlayedGamesUpdatedDto> {
        const sessionRow = await this.requireSessionRole(
            sessionId,
            actorAccountId,
            'player',
            'Only people coming to the game night can record what was played',
        )

        const status = String(sessionRow[5] ?? 'completed') as SessionStatusUpdatedDto['status']

        if (status !== 'scheduled' && status !== 'active') {
            throw new BadRequestException(`Cannot edit played games on a ${status} session`)
        }

        const detailed =
            typeof this.databaseService.recordings?.getRecordedPlays === 'function'
                ? await this.databaseService.recordings.getRecordedPlays(sessionId)
                : []

        if (new Set(detailed.map(play => play.gameId)).size !== detailed.length || detailed.some(play => play.outcome))
            throw new ConflictException('Use Edit games and players to keep each play separate.')
        const groupId = Number(sessionRow[1])
        const personIds = await this.getMeetPersonIds(sessionId)
        const availableGameIds = await this.gameIdsOnOffer(groupId, personIds)
        const playedGameIds = [...new Set(body.playedGameIds)]

        if (await this.addsUnavailableGame(sessionId, playedGameIds, availableGameIds)) {
            throw new BadRequestException('Every played game must be owned by at least one group member')
        }

        const attendees = new Set(await this.databaseService.sessions.getMeetAttendeeIds(sessionId))
        const personAttendees = new Set(personIds)
        // On a night with accounts and group people, a list left out keeps what is recorded, as with attendance.
        // Taking it as empty erased those players and their results.
        const keepsLeftOut = !body.games || (attendees.size > 0 && personAttendees.size > 0)
        const existingAccountParticipants = keepsLeftOut ? await this.databaseService.sessions.getMeetPlayedGameParticipants(sessionId) : []
        const existingPersonParticipants = keepsLeftOut ? await this.getMeetPlayedGameParticipants(sessionId) : []
        const games = body.games
            ? body.games.map(game => ({
                  gameId: game.gameId,
                  participantIds: [...new Set(game.participantIds ?? playersIn(existingAccountParticipants, game.gameId))],
              }))
            : playedGameIds.map(gameId => ({
                  gameId,
                  participantIds: playersIn(existingAccountParticipants, gameId),
              }))
        const personGames = body.games
            ? body.games.map(game => ({
                  gameId: game.gameId,
                  participantIds: [...new Set(game.participantPersonIds ?? playersIn(existingPersonParticipants, game.gameId))],
              }))
            : playedGameIds.map(gameId => ({
                  gameId,
                  participantIds: playersIn(existingPersonParticipants, gameId),
              }))

        if (body.games) {
            if (body.games.some(game => game.outcome)) throw new BadRequestException('Save outcomes on the individual play')
            const detailedGameIds = games.map(game => game.gameId)

            if (games.some((game, index) => game.participantIds.length === 0 && (personGames[index]?.participantIds.length ?? 0) === 0)) {
                throw new BadRequestException('Every played game must have at least one participant')
            }

            if (
                new Set(detailedGameIds).size !== detailedGameIds.length ||
                detailedGameIds.some(gameId => !playedGameIds.includes(gameId))
            ) {
                throw new BadRequestException('Per-game participants must be provided only for games marked as played')
            }

            if (detailedGameIds.length !== playedGameIds.length) {
                throw new BadRequestException('Every played game must include its participants')
            }

            if (games.some(game => game.participantIds.some(participantId => !attendees.has(participantId)))) {
                throw new BadRequestException('Game participants must be invited session attendees')
            }
            if (personGames.some(game => game.participantIds.some(participantId => !personAttendees.has(participantId)))) {
                throw new BadRequestException('Game participants must be invited session attendees')
            }
        }

        const onlyPeople = personIds.length > 0 && attendees.size === 0
        const activity = await this.playedGamesActivity(groupId, actorAccountId, sessionId, {
            games: onlyPeople ? [] : games,
            personGames: personIds.length > 0 ? personGames : [],
        })
        const result = onlyPeople
            ? await this.databaseService.sessions.replaceMeetPlayedPersonGames(sessionId, personGames, status, activity)
            : await this.databaseService.sessions.replaceMeetPlayedGames(
                  sessionId,
                  games,
                  status,
                  personIds.length > 0 ? personGames : [],
                  activity,
              )

        if (result.applied === false) {
            throw new ConflictException('The session changed while played games were being updated. Reload and try again.')
        }

        if (status === 'active') {
            await this.databaseService.sessions.markPlayersAttended(sessionId)
        }

        const updatedSession = {
            playedGameIds: result.playedGameIds,
            skippedGameIds: result.skippedGameIds,
            playedGameParticipants: forEveryGame(result.playedGameIds, result.playedGameParticipants),
        }

        return {
            sessionId,
            ...updatedSession,
            ...(personIds.length > 0
                ? {
                      playedGamePersonParticipants: forEveryGame(result.playedGameIds, await this.getMeetPlayedGameParticipants(sessionId)),
                  }
                : {}),
        }
    }

    /** Marks one game as played (#459). One somebody else marked meanwhile keeps the players and results they saved. */
    async markPlayedGame(
        actorAccountId: number,
        sessionId: number,
        gameId: number,
        body: MarkPlayedGameBody,
    ): Promise<MeetWithAttendeesAndGames> {
        const accountIds = body.participantIds ?? []
        const personIds = body.participantPersonIds ?? []

        return this.changePlayedGame(actorAccountId, sessionId, gameId, { type: 'mark', accountIds, personIds }, async groupId => {
            const invitedPersonIds = await this.getMeetPersonIds(sessionId)

            if (await this.addsUnavailableGame(sessionId, [gameId], await this.gameIdsOnOffer(groupId, invitedPersonIds))) {
                throw new BadRequestException('Every played game must be owned by at least one group member')
            }
            if (accountIds.length === 0 && personIds.length === 0) {
                throw new BadRequestException('Every played game must have at least one participant')
            }
            await this.requireInvited(sessionId, accountIds, personIds)
        })
    }

    /** Takes one game out of the played ones, with its players and results; the others stay as they are (#459). */
    unmarkPlayedGame(actorAccountId: number, sessionId: number, gameId: number): Promise<MeetWithAttendeesAndGames> {
        return this.changePlayedGame(actorAccountId, sessionId, gameId, { type: 'unmark' })
    }

    /** Adds one player to a played game or takes them out, leaving its other players as they are (#459). */
    async changeGamePlayer(
        actorAccountId: number,
        sessionId: number,
        gameId: number,
        body: ChangeGamePlayerBody,
    ): Promise<MeetWithAttendeesAndGames> {
        const { accountId, groupPersonId, played } = body

        if ((accountId === undefined) === (groupPersonId === undefined)) {
            throw new BadRequestException('Name exactly one of accountId or groupPersonId')
        }
        const player = { accountId: accountId ?? null, groupPersonId: groupPersonId ?? null }

        return this.changePlayedGame(actorAccountId, sessionId, gameId, { type: 'player', ...player, played }, async () => {
            // Whoever is no longer invited can still be taken out.
            if (played) {
                await this.requireInvited(
                    sessionId,
                    accountId === undefined ? [] : [accountId],
                    groupPersonId === undefined ? [] : [groupPersonId],
                )
            }
        })
    }

    private async requireInvited(sessionId: number, accountIds: Array<number>, personIds: Array<number>): Promise<void> {
        const invitedIds = new Set(await this.databaseService.sessions.getMeetAttendeeIds(sessionId))
        const invitedPersonIds = new Set(await this.getMeetPersonIds(sessionId))

        if (accountIds.some(id => !invitedIds.has(id)) || personIds.some(id => !invitedPersonIds.has(id))) {
            throw new BadRequestException('Game participants must be invited session attendees')
        }
    }

    /** One change to one played game, then the night as it is stored, with what others changed meanwhile. */
    private async changePlayedGame(
        actorAccountId: number,
        sessionId: number,
        gameId: number,
        change: PlayedGameChange,
        validate: (groupId: number) => Promise<void> = async () => undefined,
    ): Promise<MeetWithAttendeesAndGames> {
        const sessionRow = await this.requireSessionRole(
            sessionId,
            actorAccountId,
            'player',
            'Only people coming to the game night can record what was played',
        )
        const status = String(sessionRow[5] ?? 'completed') as SessionStatusUpdatedDto['status']

        if (status !== 'scheduled' && status !== 'active') {
            throw new BadRequestException(`Cannot edit played games on a ${status} session`)
        }
        const groupId = Number(sessionRow[1])

        await validate(groupId)
        const outcome = await this.databaseService.sessions.changePlayedGame(sessionId, gameId, status, change, {
            groupId,
            actorAccountId,
            type: 'session_played_changed',
            meetId: sessionId,
            data: {
                addedGameIds: change.type === 'mark' ? [gameId] : [],
                removedGameIds: change.type === 'unmark' ? [gameId] : [],
                changedGameIds: change.type === 'player' ? [gameId] : [],
            },
        })

        if (outcome === 'conflict') {
            throw new ConflictException(
                'The session changed meanwhile, or keeps each play separate. Reload, or use Edit games and players.',
            )
        }
        if (outcome === 'not-played') {
            throw new ConflictException('This game is no longer marked as played. Reload and try again.')
        }
        if (outcome === 'last-player') {
            throw new BadRequestException('Every played game must have at least one participant')
        }
        // Also when nothing changed: a retry then completes a change whose attendance was not written.
        if (status === 'active') {
            await this.databaseService.sessions.markPlayersAttended(sessionId)
        }

        return this.getSessionDetails(actorAccountId, sessionId)
    }

    async updateSessionRsvp(actorAccountId: number, sessionId: number, body: UpdateSessionRsvpBody): Promise<SessionRsvpUpdatedDto> {
        const attendee = await this.databaseService.sessions.getMeetAttendeeForAccount(sessionId, actorAccountId)
        const personAttendee =
            attendee.rows.length === 0
                ? await this.databaseService.sessions.getMeetPersonAttendeeForAccount(sessionId, actorAccountId)
                : null

        if (attendee.rows.length === 0 && (!personAttendee || personAttendee.rows.length === 0)) {
            throw new ForbiddenException('You are not invited to this session')
        }

        const status = String((attendee.rows[0] ?? personAttendee?.rows[0])?.[5] ?? 'completed')

        if (status !== 'scheduled' && status !== 'active') {
            throw new BadRequestException(`Cannot RSVP to a ${status} session`)
        }

        const invite = attendee.rows[0] ?? personAttendee?.rows[0]
        const groupPersonId = attendee.rows.length > 0 ? undefined : Number(personAttendee?.rows[0]?.[1])
        // Answering the same again is not news.
        const activity: GroupActivityEntry | undefined =
            String(invite?.[2]) === body.rsvpStatus
                ? undefined
                : {
                      groupId: Number(invite?.[6]),
                      actorAccountId,
                      type: 'session_rsvp',
                      meetId: sessionId,
                      groupPersonId,
                      data: { rsvpStatus: body.rsvpStatus },
                  }
        const result =
            groupPersonId === undefined
                ? await this.databaseService.sessions.updateMeetAttendeeRsvp(sessionId, actorAccountId, body.rsvpStatus, activity)
                : await this.databaseService.sessions.updateMeetPersonAttendeeRsvp(sessionId, groupPersonId, body.rsvpStatus, activity)

        if (result.rowsAffected !== 1) {
            throw new NotFoundException('Session invite not found')
        }

        // Someone who can't make it no longer votes or brings anything (#114, #115).
        if (body.rsvpStatus === 'declined') {
            await this.databaseService.sessions.forgetWhoIsNotComing(sessionId)
        }

        return { sessionId, rsvpStatus: body.rsvpStatus }
    }

    async updateSessionAttendance(
        actorAccountId: number,
        sessionId: number,
        body: UpdateSessionAttendanceBody,
    ): Promise<SessionAttendanceUpdatedDto> {
        const sessionRow = await this.requireSessionRole(
            sessionId,
            actorAccountId,
            'player',
            'Only people coming to the game night can record who came',
        )

        const status = String(sessionRow[5] ?? 'completed')

        if (status !== 'active' && status !== 'completed') {
            throw new BadRequestException(`Cannot record attendance for a ${status} session`)
        }

        if (!body.attendedIds && !body.attendedPersonIds) {
            throw new BadRequestException('Send who attended in attendedIds, attendedPersonIds, or both')
        }

        const invitedIds = new Set(await this.databaseService.sessions.getMeetAttendeeIds(sessionId))
        const invitedPersonIds = new Set(await this.getMeetPersonIds(sessionId))

        // A list left out keeps what is recorded: a night can have both accounts and group people.
        const recordedIds = invitedIds.size > 0 ? await this.databaseService.sessions.getMeetAttendedAccountIds(sessionId) : []
        const recordedPersonIds = invitedPersonIds.size > 0 ? await this.databaseService.sessions.getMeetAttendedPersonIds(sessionId) : []
        const attendedIds = body.attendedIds ?? recordedIds
        const attendedPersonIds = body.attendedPersonIds ?? recordedPersonIds

        if (attendedIds.some(accountId => !invitedIds.has(accountId))) {
            throw new BadRequestException('Attendance can only be recorded for invited members')
        }

        if (attendedPersonIds.some(groupPersonId => !invitedPersonIds.has(groupPersonId))) {
            throw new BadRequestException('Attendance can only be recorded for invited group people')
        }

        const sameIds = (a: Array<number>, b: Array<number>) => listChange(a, b).added.length === 0 && listChange(a, b).removed.length === 0
        const unchanged =
            (invitedIds.size === 0 || sameIds(recordedIds, attendedIds)) &&
            (invitedPersonIds.size === 0 || sameIds(recordedPersonIds, attendedPersonIds))
        const activity: GroupActivityEntry | undefined = unchanged
            ? undefined
            : {
                  groupId: Number(sessionRow[1]),
                  actorAccountId,
                  type: 'session_attendance_changed',
                  meetId: sessionId,
                  data: { attendedAccountIds: attendedIds, attendedPersonIds },
              }

        const savesPeople = invitedPersonIds.size > 0 && Boolean(body.attendedPersonIds)

        if (invitedIds.size > 0 && body.attendedIds) {
            await this.databaseService.sessions.updateMeetAttendance(sessionId, attendedIds, savesPeople ? undefined : activity)
        }
        if (savesPeople) {
            await this.databaseService.sessions.updateMeetPersonAttendance(sessionId, attendedPersonIds, activity)
        }
        // Whoever played a game was there, whatever the list said.
        await this.databaseService.sessions.markPlayersAttended(sessionId)

        return { sessionId, attendedIds, attendedPersonIds: invitedPersonIds.size > 0 ? attendedPersonIds : undefined }
    }

    /** Records whether one person came, then answers the night as stored; what others marked meanwhile stays (#459). */
    async changeSessionAttendance(
        actorAccountId: number,
        sessionId: number,
        body: ChangeAttendanceBody,
    ): Promise<MeetWithAttendeesAndGames> {
        const { accountId, groupPersonId, attended } = body

        if ((accountId === undefined) === (groupPersonId === undefined)) {
            throw new BadRequestException('Name exactly one of accountId or groupPersonId')
        }
        const sessionRow = await this.requireSessionRole(
            sessionId,
            actorAccountId,
            'player',
            'Only people coming to the game night can record who came',
        )
        const outcome = await this.databaseService.sessions.changeAttendance(
            sessionId,
            accountId === undefined ? { groupPersonId: groupPersonId as number } : { accountId },
            attended,
            (attendedAccountIds, attendedPersonIds) => ({
                groupId: Number(sessionRow[1]),
                actorAccountId,
                type: 'session_attendance_changed',
                meetId: sessionId,
                data: { attendedAccountIds, attendedPersonIds },
            }),
        )

        if (outcome === 'conflict') {
            throw new BadRequestException('Attendance can only be recorded on a session going on or finished')
        }
        if (outcome === 'not-invited') {
            throw new BadRequestException('Attendance can only be recorded for people invited to the session')
        }

        return this.getSessionDetails(actorAccountId, sessionId)
    }

    /**
     * Replaces who won one played game, and their scores. Any member of the
     * group can record results, also after the session is completed.
     */
    async updateGameResults(
        actorAccountId: number,
        sessionId: number,
        gameId: number,
        body: UpdateGameResultsBody,
    ): Promise<GameResultsUpdatedDto> {
        const session = await this.databaseService.sessions.getMeetByIdForAccount(sessionId, actorAccountId)

        if (session.rows.length === 0) {
            throw new NotFoundException(`Session with id ${sessionId} not found`)
        }

        const detailed =
            typeof this.databaseService.recordings?.getRecordedPlays === 'function'
                ? await this.databaseService.recordings.getRecordedPlays(sessionId)
                : []

        if (detailed.filter(play => play.gameId === gameId).length > 1 || detailed.some(play => play.gameId === gameId && play.outcome))
            throw new ConflictException('Choose the individual play before recording its results.')
        const participants = await this.databaseService.sessions.getPlayedGameParticipantIds(sessionId, gameId)

        if (!participants.played) {
            throw new BadRequestException('Results can only be recorded for a game marked as played')
        }

        const accountIds = new Set(participants.accountIds)
        const personIds = new Set(participants.personIds)
        const seen = new Set<string>()
        const results = []

        for (const entry of body.results) {
            const hasAccount = entry.accountId !== undefined
            const hasPerson = entry.groupPersonId !== undefined

            if (hasAccount === hasPerson) {
                throw new BadRequestException('Each result names exactly one of accountId or groupPersonId')
            }

            const key = hasAccount ? `a${entry.accountId}` : `p${entry.groupPersonId}`
            const played = hasAccount ? accountIds.has(entry.accountId as number) : personIds.has(entry.groupPersonId as number)

            if (!played) {
                throw new BadRequestException('Only people who played this game can have a result')
            }
            if (seen.has(key)) {
                throw new BadRequestException('Each person may only have one result per game')
            }
            seen.add(key)

            const score = entry.score ?? null

            // A loser without a score says nothing the absence of a row doesn't.
            if (!entry.isWinner && score === null) continue

            results.push({
                accountId: hasAccount ? (entry.accountId as number) : null,
                groupPersonId: hasPerson ? (entry.groupPersonId as number) : null,
                isWinner: entry.isWinner,
                score,
            })
        }

        const saved = await this.databaseService.sessions.replaceGameResults(
            sessionId,
            gameId,
            results,
            {
                groupId: Number(session.rows[0]?.[1]),
                actorAccountId,
                type: 'session_results_changed',
                meetId: sessionId,
                gameId,
                data: {
                    winnerAccountIds: results.filter(row => row.isWinner && row.accountId !== null).map(row => row.accountId as number),
                    winnerPersonIds: results
                        .filter(row => row.isWinner && row.groupPersonId !== null)
                        .map(row => row.groupPersonId as number),
                    scored: results.some(row => row.score !== null),
                },
            },
            body.previousResults?.map(entry => ({
                accountId: entry.accountId ?? null,
                groupPersonId: entry.groupPersonId ?? null,
                isWinner: entry.isWinner,
                score: entry.score ?? null,
            })),
        )

        if (saved === false) {
            throw new ConflictException('Someone else changed these results meanwhile. Check them before saving again.')
        }

        return { sessionId, gameId, results }
    }

    // Call queries on their domain object (databaseService.groups / .sessions): they read
    // this.database, so calling them with databaseService as `this` fails at runtime.
    /**
     * Who may do what on a game night (ADR-0019). The organizer is whoever planned it or the group owner;
     * a player is the organizer or anyone invited who has not declined. Throws 403 with `forbidden`
     * when the actor lacks the role, and 404 when the session is not in one of their groups.
     */
    private async requireSessionRole(sessionId: number, actorAccountId: number, role: 'organizer' | 'player', forbidden: string) {
        const [sessionRow] = (await this.databaseService.sessions.getMeetAccessForAccount(sessionId, actorAccountId)).rows

        if (!sessionRow) {
            throw new NotFoundException(`Session with id ${sessionId} not found`)
        }

        const isOrganizer = Number(sessionRow[2]) === actorAccountId || Number(sessionRow[8]) === 1
        const myRsvpStatus = sessionRow[9] === null || sessionRow[9] === undefined ? null : String(sessionRow[9])
        const isPlayer = isOrganizer || (myRsvpStatus !== null && myRsvpStatus !== 'declined')

        if (role === 'organizer' ? !isOrganizer : !isPlayer) {
            throw new ForbiddenException(forbidden)
        }

        return sessionRow
    }

    /**
     * The history entry for a change to the games played (ADR-0020): which games joined or left the
     * list, and which kept their place with different players. Undefined when nothing changes.
     */
    private async playedGamesActivity(
        groupId: number,
        actorAccountId: number,
        sessionId: number,
        next: {
            games: Array<{ gameId: number; participantIds: Array<number> }>
            personGames: Array<{ gameId: number; participantIds: Array<number> }>
        },
    ): Promise<GroupActivityEntry | undefined> {
        const sessions = this.databaseService.sessions
        const [playedBefore, accountsBefore, peopleBefore] = await Promise.all([
            sessions.getPlayedGameIdsByMeetId(sessionId),
            sessions.getMeetPlayedGameParticipants(sessionId),
            this.getMeetPlayedGameParticipants(sessionId),
        ])
        const playedAfter = [...new Set([...next.games, ...next.personGames].map(game => game.gameId))]
        const played = listChange(playedBefore, playedAfter)
        const changedGameIds = [
            ...new Set([
                ...gamesWithChangedPlayers(playedBefore, accountsBefore, next.games),
                ...gamesWithChangedPlayers(playedBefore, peopleBefore, next.personGames),
            ]),
        ]

        if (played.added.length === 0 && played.removed.length === 0 && changedGameIds.length === 0) return undefined
        return {
            groupId,
            actorAccountId,
            type: 'session_played_changed',
            meetId: sessionId,
            data: { addedGameIds: played.added, removedGameIds: played.removed, changedGameIds },
        }
    }

    private async getMeetPersonIds(sessionId: number): Promise<Array<number>> {
        const sessions = this.databaseService.sessions

        return typeof sessions.getMeetPersonIds === 'function' ? sessions.getMeetPersonIds(sessionId) : []
    }

    private async getGroupPeople(groupId: number) {
        const groups = this.databaseService.groups

        return typeof groups.getGroupPeople === 'function' ? groups.getGroupPeople(groupId) : { rows: [] }
    }

    /**
     * The games a night can shortlist or play: anything someone in the group owns, invited or not (who isn't coming
     * may lend it), and what the people of the night own.
     */
    private async gameIdsOnOffer(groupId: number, groupPersonIds: Array<number>): Promise<Set<number>> {
        const [ofGroup, ofPeople] = await Promise.all([
            this.databaseService.groups.getGroupAvailableGameIds(groupId),
            this.getGroupAvailableGameIdsForPeople(groupId, groupPersonIds),
        ])

        return new Set([...ofGroup, ...ofPeople])
    }

    private async getGroupAvailableGameIdsForPeople(groupId: number, groupPersonIds: Array<number>): Promise<Array<number>> {
        if (groupPersonIds.length === 0) return []
        const groups = this.databaseService.groups

        return typeof groups.getGroupAvailableGameIdsForPeople === 'function'
            ? groups.getGroupAvailableGameIdsForPeople(groupId, groupPersonIds)
            : []
    }

    private async getMeetPlayedGameParticipants(meetId: number): Promise<Array<{ gameId: number; participantIds: Array<number> }>> {
        const sessions = this.databaseService.sessions

        return typeof sessions.getMeetPlayedGamePersonParticipants === 'function'
            ? sessions.getMeetPlayedGamePersonParticipants(meetId)
            : []
    }
}

type GamePlayers = { gameId: number; participantIds: Array<number> }

function playersIn(games: Array<GamePlayers>, gameId: number): Array<number> {
    return games.find(game => game.gameId === gameId)?.participantIds ?? []
}

/** Lists a game nobody of that kind played as empty, as reading the night does: left out, the page offers everyone. */
function forEveryGame(gameIds: Array<number>, games: Array<GamePlayers>): Array<GamePlayers> {
    return gameIds.map(gameId => ({ gameId, participantIds: playersIn(games, gameId) }))
}

/** The `Idempotency-Key` of a creation, and what to do when it repeats an earlier one (#246). */
export type SessionIdempotency = { key?: string; onReplay?: () => void }
