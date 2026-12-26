import { BadRequestException } from '@nestjs/common'

import { containsPattern, LIKE_ESCAPE } from '../like-pattern.js'
import { resolvedTitleSql } from '../resolved-title.js'

import { activityStatements, recordInTransaction } from './group-activity.queries.js'
import { deleteGroupRows, departGroup } from './group-lifecycle.js'
import { SUGGESTED_PERSON } from './invitations.queries.js'

import type { TakeoverSnapshot } from './takeover.queries.js'
import type { GroupActivityEntry } from '../../../../common/types/group-activity.type.js'
import type { GroupGameInterestBody } from '../../../../common/types/group-game-interest.type.js'
import type { CreateGroupMembershipBody } from '../../../../common/types/group-membership.type.js'
import type {
    CreateGroupPersonBody,
    GroupPersonGameOwnershipDto,
    GroupPersonGamePreferenceDto,
    UpdateGroupPersonBody,
} from '../../../../common/types/group-person.type.js'
import type { CreateGroupBody, UpdateGroupBody } from '../../../../common/types/group.type.js'
import type { DatabaseService } from '../database.service.js'

/**
 * Whether a linked group person's account is still in the group: a member, or the owner (always one). People without
 * an account have no membership to lose. `person` is the `GroupPerson` alias of the query.
 */
const inGroupSql = (person: string) => `(
    ${person}.kind <> 'linked'
    OR EXISTS (SELECT 1 FROM GroupMembership inGroup WHERE inGroup.groupId = ${person}.groupId AND inGroup.accountId = ${person}.accountId)
    OR EXISTS (SELECT 1 FROM UserGroup ownGroup WHERE ownGroup.id = ${person}.groupId AND ownGroup.createdBy = ${person}.accountId)
)`

/**
 * Whether what a group person owns counts as the group's: active, and still in the group. Someone who left counts like
 * an archived person (ADR-0018, #461).
 */
const countsForGroupSql = (person: string) => `${person}.status = 'active' AND ${inGroupSql(person)}`

/**
 * Where a group person stands in their group, as column 10 of every group-person read
 * (ADR-0018): `deleted` when their account is deleted, `left` when they were archived or
 * their account is no longer a member (the owner always is), otherwise `member`.
 */
export const PERSON_STANDING = `
    CASE
        WHEN gp.accountId IS NOT NULL AND EXISTS (SELECT 1 FROM Account a WHERE a.id = gp.accountId AND a.isDeleted = 1) THEN 'deleted'
        WHEN gp.status = 'archived' THEN 'left'
        WHEN NOT ${inGroupSql('gp')} THEN 'left'
        ELSE 'member'
    END AS standing`

/**
 * A group person's name and avatar as everyone sees them. A person with an account shows the
 * account's current name and avatar, as the group's member list does; the row keeps only the copy
 * taken when they joined, which a later change in Settings → Profile never reaches. A person
 * without an account shows the row's own, which the owner edits. Names are resolved when read
 * (ADR-0020), and a deleted account is already named "Deleted account" (ADR-0018). The copies
 * written when someone joins or claims a person are only a fallback for a missing account row.
 */
export const PERSON_NAME = `COALESCE((SELECT COALESCE(NULLIF(TRIM(pa.displayName), ''), pa.username) FROM Account pa WHERE pa.id = gp.accountId), gp.displayName)`
export const PERSON_AVATAR = `CASE WHEN gp.accountId IS NULL THEN gp.avatar ELSE (SELECT pa.avatar FROM Account pa WHERE pa.id = gp.accountId) END`

export const PERSON_COLUMNS = `gp.id, gp.groupId, gp.accountId, gp.kind, gp.status, ${PERSON_NAME} AS displayName, ${PERSON_AVATAR} AS avatar, gp.createdAt, gp.updatedAt, gp.claimedAt, ${PERSON_STANDING}`

/** Groups, memberships, group people, and acquisition interest. */
export class GroupQueries {
    constructor(private readonly database: DatabaseService) {}

    /**
     * The groups an account owns or belongs to, oldest first. Two indexed lookups joined by UNION, which also drops a
     * group found both ways: an OR across the two tables made SQLite scan every group (#249).
     */
    getGroupsForAccount(accountId: number) {
        return this.database.execute({
            sql: `
                SELECT ug.* FROM UserGroup ug WHERE ug.createdBy = ?
                UNION
                SELECT ug.* FROM GroupMembership gm JOIN UserGroup ug ON ug.id = gm.groupId WHERE gm.accountId = ?
                ORDER BY id
            `,
            args: [accountId, accountId],
        })
    }

    getGroupById(id: number) {
        return this.database.execute({
            sql: 'SELECT * FROM UserGroup WHERE id = ?',
            args: [id],
        })
    }

    getGroupsByIds(ids: Array<number>) {
        return this.database.execute({
            sql: `SELECT * FROM UserGroup WHERE id IN (${ids.map(() => '?').join(', ')})`,
            args: ids,
        })
    }

    getGroupByName(name: string) {
        return this.database.execute({
            sql: 'SELECT * FROM UserGroup WHERE name = ?',
            args: [name],
        })
    }

    async createGroup(groupDto: CreateGroupBody) {
        await this.database.execute({
            sql: 'INSERT INTO UserGroup (name, createdBy) VALUES (?, ?)',
            args: [groupDto.name, groupDto.createdBy],
        })
    }

    async createGroupWithMembership(groupDto: CreateGroupBody) {
        const transaction = await this.database.transaction('write')

        try {
            const groupResult = await transaction.execute({
                sql: 'INSERT INTO UserGroup (name, createdBy) VALUES (?, ?)',
                args: [groupDto.name, groupDto.createdBy],
            })
            const groupId = Number(groupResult.lastInsertRowid)

            await transaction.execute({
                sql: 'INSERT INTO GroupMembership (accountId, groupId) VALUES (?, ?)',
                args: [groupDto.createdBy, groupId],
            })

            await transaction.execute({
                sql: `
                    INSERT INTO GroupPerson (groupId, accountId, kind, status, displayName, avatar, createdByAccountId, claimedAt)
                    SELECT ?, a.id, 'linked', 'active', COALESCE(NULLIF(a.displayName, ''), a.username), a.avatar, ?, CURRENT_TIMESTAMP
                    FROM Account a
                    WHERE a.id = ?
                `,
                args: [groupId, groupDto.createdBy, groupDto.createdBy],
            })

            await transaction.commit()
            return { groupId }
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    async updateGroup(id: number, partialGroupDto: UpdateGroupBody) {
        // Array to store fields to update
        const fields = []
        const args = []

        // Dynamically build the update query based on the provided properties
        if (partialGroupDto.name) {
            fields.push('name = ?')
            args.push(partialGroupDto.name)
        }

        // Error if no fields are provided
        if (fields.length === 0) {
            throw new BadRequestException('No fields to update')
        }

        // Add user id as the last argument
        args.push(id)

        // Construct the final query
        const sql = `
          UPDATE UserGroup
          SET ${fields.join(', ')}
          WHERE id = ?
        `

        // Execute the query
        await this.database.execute({ sql, args })

        // Return the updated user
        return this.getGroupById(id)
    }

    async deleteGroupById(id: number) {
        const transaction = await this.database.transaction('write')

        try {
            const rowsAffected = await deleteGroupRows(transaction, id)

            await transaction.commit()
            return { rowsAffected }
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    getGroupMemberships() {
        return this.database.execute('SELECT * FROM GroupMembership')
    }

    getGroupMembershipById(accountId: number, groupId: number) {
        return this.database.execute({
            sql: 'SELECT * FROM GroupMembership WHERE accountId = ? AND groupId = ?',
            args: [accountId, groupId],
        })
    }

    getGroupMembershipsByAccountId(accountId: number) {
        return this.database.execute({
            sql: 'SELECT * FROM GroupMembership WHERE accountId = ?',
            args: [accountId],
        })
    }

    getGroupMembershipsByGroupId(groupId: number) {
        return this.database.execute({
            sql: 'SELECT * FROM GroupMembership WHERE groupId = ?',
            args: [groupId],
        })
    }

    /** The memberships of many groups in one query (#262). */
    getGroupMembershipsByGroupIds(ids: Array<number>) {
        return this.database.execute({
            // In account order within each group, as one group's members have always come (#289).
            sql: `SELECT * FROM GroupMembership WHERE groupId IN (${ids.map(() => '?').join(', ')}) ORDER BY groupId, accountId`,
            args: ids,
        })
    }

    async getGroupMemberIds(groupId: number): Promise<Array<number>> {
        const resultSet = await this.database.execute({
            sql: 'SELECT accountId FROM GroupMembership WHERE groupId = ?',
            args: [groupId],
        })

        return resultSet.rows.map(row => Number(row[0]))
    }

    async getGroupAvailableGameIds(groupId: number): Promise<Array<number>> {
        const resultSet = await this.database.execute({
            sql: `
                SELECT DISTINCT gameId
                FROM (
                    SELECT og.gameId
                    FROM OwnedGame og
                    INNER JOIN GroupMembership gm ON gm.accountId = og.accountId
                    WHERE gm.groupId = ?
                    UNION
                    SELECT gpo.gameId
                    FROM GroupPersonGameOwnership gpo
                    INNER JOIN GroupPerson gp ON gp.id = gpo.groupPersonId
                    WHERE gp.groupId = ? AND ${countsForGroupSql('gp')} AND gpo.status = 'asserted'
                ) available
            `,
            args: [groupId, groupId],
        })

        return resultSet.rows.map(row => Number(row[0]))
    }

    async getGroupAvailableGameIdsForPeople(groupId: number, groupPersonIds: Array<number>): Promise<Array<number>> {
        if (groupPersonIds.length === 0) return []

        const placeholders = groupPersonIds.map(() => '?').join(', ')
        const resultSet = await this.database.execute({
            sql: `
                SELECT DISTINCT gameId
                FROM (
                    SELECT gpo.gameId
                    FROM GroupPersonGameOwnership gpo
                    INNER JOIN GroupPerson gp ON gp.id = gpo.groupPersonId
                    WHERE gp.groupId = ? AND gp.status = 'active'
                      AND gp.id IN (${placeholders}) AND gpo.status = 'asserted'
                    UNION
                    SELECT og.gameId
                    FROM OwnedGame og
                    INNER JOIN GroupPerson gp ON gp.accountId = og.accountId
                    WHERE gp.groupId = ? AND gp.status = 'active'
                      AND gp.id IN (${placeholders})
                ) available
            `,
            args: [groupId, ...groupPersonIds, groupId, ...groupPersonIds],
        })

        return resultSet.rows.map(row => Number(row[0]))
    }

    getActivePlaceholdersByGroupIds(groupIds: Array<number>) {
        return this.database.execute({
            sql: `
                SELECT id, groupId, displayName, avatar
                FROM GroupPerson
                WHERE groupId IN (${groupIds.map(() => '?').join(', ')}) AND kind = 'placeholder' AND status = 'active'
                ORDER BY groupId, displayName
            `,
            args: groupIds,
        })
    }

    getAssertedOwnershipByGroupIds(groupIds: Array<number>) {
        return this.database.execute({
            sql: `
                SELECT o.groupPersonId, o.gameId
                FROM GroupPersonGameOwnership o
                INNER JOIN GroupPerson gp ON gp.id = o.groupPersonId
                WHERE gp.groupId IN (${groupIds.map(() => '?').join(', ')}) AND o.status = 'asserted'
            `,
            args: groupIds,
        })
    }

    getGroupPeople(groupId: number, includeArchived = false) {
        return this.database.execute({
            sql: `
                SELECT ${PERSON_COLUMNS}
                FROM GroupPerson gp
                WHERE gp.groupId = ? ${includeArchived ? '' : "AND gp.status = 'active'"}
                ORDER BY gp.status ASC, ${PERSON_NAME} COLLATE NOCASE ASC, gp.id ASC
            `,
            args: [groupId],
        })
    }

    /**
     * The people of many groups in one query, as `getGroupPeople` reads one group's: the same columns, and the same
     * order within each group. A history of nights in several groups reads its people once, not once per group.
     * `groupIds` must not be empty.
     */
    getGroupPeopleByGroupIds(groupIds: Array<number>, includeArchived = false) {
        return this.database.execute({
            sql: `
                SELECT ${PERSON_COLUMNS}
                FROM GroupPerson gp
                WHERE gp.groupId IN (${groupIds.map(() => '?').join(', ')}) ${includeArchived ? '' : "AND gp.status = 'active'"}
                ORDER BY gp.groupId ASC, gp.status ASC, ${PERSON_NAME} COLLATE NOCASE ASC, gp.id ASC
            `,
            args: groupIds,
        })
    }

    /**
     * The people this account may take over in the group, with whether an invitation suggested them (#278): every active
     * person without an account, while the account is not one of the group's people itself. Membership is the caller's.
     */
    getClaimableGroupPersonIds(groupId: number, accountId: number) {
        return this.database.execute({
            sql: `
                SELECT gp.id, CASE WHEN ${SUGGESTED_PERSON} THEN 1 ELSE 0 END AS suggested
                FROM GroupPerson gp
                WHERE gp.groupId = ? AND gp.status = 'active' AND gp.kind = 'placeholder'
                  AND gp.accountId IS NULL
                  AND NOT EXISTS (SELECT 1 FROM GroupPerson own WHERE own.groupId = gp.groupId AND own.accountId = ?)
                ORDER BY gp.id ASC
            `,
            args: [accountId, groupId, accountId],
        })
    }

    getGroupPersonGameCatalog(search: string, locale: string, limit = 100) {
        const normalizedSearch = search.trim().toLowerCase()
        const resolved = resolvedTitleSql('g.id', locale)

        return this.database.execute({
            sql: `
                SELECT
                    g.id,
                    g.imageUrl,
                    g.gameAvgDuration,
                    g.minPlayers,
                    g.maxPlayers,
                    ${resolved.title} AS title,
                    ${resolved.language} AS titleLanguage
                FROM Game g
                WHERE ${resolved.title} IS NOT NULL
                  AND (? = '' OR EXISTS (SELECT 1 FROM GameEdition s WHERE s.gameId = g.id AND lower(s.normalizedTitle) LIKE ? ${LIKE_ESCAPE}))
                ORDER BY lower(${resolved.title}), g.id ASC
                LIMIT ?
            `,
            args: [normalizedSearch, containsPattern(normalizedSearch), Math.min(Math.max(limit, 1), 100)],
        })
    }

    /** Where each account stands in each group, the account-only twin of a person's standing. */
    getAccountStandings(groupIds: Array<number>, accountIds: Array<number>) {
        return this.database.execute({
            sql: `
                SELECT ug.id AS groupId, a.id AS accountId,
                    CASE
                        WHEN a.isDeleted = 1 THEN 'deleted'
                        WHEN ug.createdBy = a.id
                            OR EXISTS (SELECT 1 FROM GroupMembership gm WHERE gm.groupId = ug.id AND gm.accountId = a.id) THEN 'member'
                        ELSE 'left'
                    END AS standing
                FROM UserGroup ug
                CROSS JOIN Account a
                WHERE ug.id IN (${groupIds.map(() => '?').join(', ')}) AND a.id IN (${accountIds.map(() => '?').join(', ')})
            `,
            args: [...groupIds, ...accountIds],
        })
    }

    getGroupPersonById(groupPersonId: number, groupId: number) {
        return this.database.execute({
            sql: `SELECT ${PERSON_COLUMNS} FROM GroupPerson gp WHERE gp.id = ? AND gp.groupId = ?`,
            args: [groupPersonId, groupId],
        })
    }

    /** Creates a person without an account, with its `person_added` history entry. */
    async createGroupPerson(groupId: number, createdByAccountId: number, body: CreateGroupPersonBody) {
        const transaction = await this.database.transaction('write')

        try {
            const result = await transaction.execute({
                sql: `
                    INSERT INTO GroupPerson (groupId, kind, status, displayName, avatar, createdByAccountId)
                    VALUES (?, 'placeholder', 'active', ?, ?, ?)
                `,
                args: [groupId, body.displayName, body.avatar ? JSON.stringify(body.avatar) : null, createdByAccountId],
            })

            await recordInTransaction(transaction, {
                groupId,
                actorAccountId: createdByAccountId,
                type: 'person_added',
                groupPersonId: Number(result.lastInsertRowid),
            })
            await transaction.commit()
            return result
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    createLinkedGroupPerson(groupId: number, accountId: number, displayName: string, avatar: string | null) {
        return this.database.execute({
            sql: `
                INSERT INTO GroupPerson (groupId, accountId, kind, status, displayName, avatar, createdByAccountId, claimedAt)
                SELECT ?, ?, 'linked', 'active', ?, ?, ?, CURRENT_TIMESTAMP
                WHERE EXISTS (SELECT 1 FROM GroupMembership WHERE groupId = ? AND accountId = ?)
                  AND NOT EXISTS (SELECT 1 FROM GroupPerson WHERE groupId = ? AND accountId = ?)
            `,
            args: [groupId, accountId, displayName, avatar ?? null, accountId, groupId, accountId, groupId, accountId],
        })
    }

    getLinkedGroupPersonByAccount(groupId: number, accountId: number) {
        return this.database.execute({
            sql: `SELECT ${PERSON_COLUMNS} FROM GroupPerson gp WHERE gp.groupId = ? AND gp.accountId = ? AND gp.kind = 'linked'`,
            args: [groupId, accountId],
        })
    }

    async updateGroupPerson(groupPersonId: number, groupId: number, body: UpdateGroupPersonBody, activity?: GroupActivityEntry) {
        const fields: Array<string> = []
        const args: Array<string | number | null> = []

        if (body.displayName !== undefined) {
            fields.push('displayName = ?')
            args.push(body.displayName)
        }
        if (body.avatar !== undefined) {
            fields.push('avatar = ?')
            args.push(body.avatar ? JSON.stringify(body.avatar) : null)
        }
        if (body.status !== undefined) {
            fields.push('status = ?')
            args.push(body.status)
        }

        if (fields.length === 0) {
            throw new BadRequestException('No group person fields to update')
        }

        fields.push('updatedAt = CURRENT_TIMESTAMP')
        args.push(groupPersonId, groupId)

        const [result] = await this.database.batch([
            { sql: `UPDATE GroupPerson SET ${fields.join(', ')} WHERE id = ? AND groupId = ?`, args },
            ...activityStatements(activity, { onlyIfChanged: true }),
        ])

        return { rowsAffected: result?.rowsAffected ?? 0 }
    }

    /**
     * Takes over a person without an account (#278, ADR-0027): any member who is not one of the group's people yet may
     * take over any active one. Before changing anything it keeps a snapshot of the person (`GroupPersonTakeover`), so
     * the group can undo a wrong pick for 30 days.
     */
    async claimGroupPerson(input: {
        groupId: number
        groupPersonId: number
        accountId: number
        keepOwnershipGameIds: Array<number>
        keepPreferenceGameIds: Array<number>
        importOwnershipToCollection: boolean
        activity?: GroupActivityEntry
    }): Promise<{ claimed: boolean; alreadyClaimed: boolean; addedToShelf: Array<number> }> {
        const transaction = await this.database.transaction('write')

        try {
            const candidate = await transaction.execute({
                sql: `
                    SELECT gp.id, gp.displayName, gp.avatar, gp.status
                    FROM GroupPerson gp
                    WHERE gp.id = ? AND gp.groupId = ? AND gp.status = 'active'
                      AND gp.kind = 'placeholder' AND gp.accountId IS NULL
                      AND EXISTS (SELECT 1 FROM GroupMembership gm WHERE gm.groupId = gp.groupId AND gm.accountId = ?)
                      AND NOT EXISTS (SELECT 1 FROM GroupPerson own WHERE own.groupId = gp.groupId AND own.accountId = ?)
                `,
                args: [input.groupPersonId, input.groupId, input.accountId, input.accountId],
            })
            const [person] = candidate.rows

            if (!person) {
                const existing = await transaction.execute({
                    sql: 'SELECT accountId FROM GroupPerson WHERE id = ? AND groupId = ?',
                    args: [input.groupPersonId, input.groupId],
                })

                await transaction.commit()
                return { claimed: false, alreadyClaimed: Number(existing.rows[0]?.[0] ?? 0) === input.accountId, addedToShelf: [] }
            }

            const ownership = await transaction.execute({
                sql: `
                    SELECT gameId, status, source, enteredByAccountId, confirmedByAccountId, createdAt, updatedAt
                    FROM GroupPersonGameOwnership WHERE groupPersonId = ?
                `,
                args: [input.groupPersonId],
            })
            const preferences = await transaction.execute({
                sql: 'SELECT gameId, preference, source, enteredByAccountId, createdAt, updatedAt FROM GroupPersonGamePreference WHERE groupPersonId = ?',
                args: [input.groupPersonId],
            })
            const meets = await transaction.execute({
                sql: `
                    SELECT meetId FROM MeetPersonAttendee WHERE groupPersonId = ?
                    UNION SELECT meetId FROM MeetPersonGame WHERE groupPersonId = ?
                    UNION SELECT meetId FROM MeetGameResult WHERE groupPersonId = ?
                    UNION SELECT meetId FROM MeetGame WHERE broughtByPersonId = ?
                `,
                args: [input.groupPersonId, input.groupPersonId, input.groupPersonId, input.groupPersonId],
            })
            const snapshot: TakeoverSnapshot = {
                displayName: String(person.displayName),
                avatar: person.avatar === null ? null : String(person.avatar),
                status: String(person.status),
                ownership: ownership.rows.map(row => ({
                    gameId: Number(row.gameId),
                    status: String(row.status),
                    source: String(row.source),
                    enteredByAccountId: Number(row.enteredByAccountId),
                    confirmedByAccountId: row.confirmedByAccountId === null ? null : Number(row.confirmedByAccountId),
                    createdAt: row.createdAt === null ? null : String(row.createdAt),
                    updatedAt: row.updatedAt === null ? null : String(row.updatedAt),
                })),
                preferences: preferences.rows.map(row => ({
                    gameId: Number(row.gameId),
                    preference: String(row.preference),
                    source: String(row.source),
                    enteredByAccountId: Number(row.enteredByAccountId),
                    createdAt: row.createdAt === null ? null : String(row.createdAt),
                    updatedAt: row.updatedAt === null ? null : String(row.updatedAt),
                })),
                meetIds: meets.rows.map(row => Number(row[0])),
            }
            const keepOwnership = new Set(input.keepOwnershipGameIds)
            const keepPreferences = new Set(input.keepPreferenceGameIds)

            const update = await transaction.execute({
                sql: `
                    UPDATE GroupPerson
                    SET accountId = ?, kind = 'linked', claimedAt = CURRENT_TIMESTAMP, updatedAt = CURRENT_TIMESTAMP
                    WHERE id = ? AND groupId = ? AND kind = 'placeholder' AND accountId IS NULL
                `,
                args: [input.accountId, input.groupPersonId, input.groupId],
            })

            if (update.rowsAffected !== 1) {
                await transaction.rollback()
                return { claimed: false, alreadyClaimed: false, addedToShelf: [] }
            }

            await transaction.execute({
                sql: 'INSERT OR REPLACE INTO GroupPersonTakeover (groupPersonId, groupId, accountId, snapshot) VALUES (?, ?, ?, ?)',
                args: [input.groupPersonId, input.groupId, input.accountId, JSON.stringify(snapshot)],
            })

            // Taking someone over uses up any suggestion to the claimer in this group (#277). Anyone else suggested this
            // person loses that suggestion: a member's leftover one goes, and an invitation not accepted yet stays as a
            // plain invitation to the group.
            await transaction.batch([
                { sql: 'DELETE FROM Invitation WHERE groupId = ? AND toAccountId = ?', args: [input.groupId, input.accountId] },
                {
                    sql: `
                        DELETE FROM Invitation
                        WHERE groupId = ? AND groupPersonId = ?
                          AND EXISTS (SELECT 1 FROM GroupMembership gm WHERE gm.groupId = Invitation.groupId AND gm.accountId = Invitation.toAccountId)
                    `,
                    args: [input.groupId, input.groupPersonId],
                },
                {
                    sql: 'UPDATE Invitation SET groupPersonId = NULL WHERE groupId = ? AND groupPersonId = ?',
                    args: [input.groupId, input.groupPersonId],
                },
            ])

            await transaction.batch(
                snapshot.ownership
                    .filter(row => row.status === 'asserted')
                    .map(row => ({
                        sql: `
                            UPDATE GroupPersonGameOwnership
                            SET status = ?, source = 'claimed_import', enteredByAccountId = ?, updatedAt = CURRENT_TIMESTAMP
                            WHERE groupPersonId = ? AND gameId = ?
                        `,
                        args: [keepOwnership.has(row.gameId) ? 'asserted' : 'rejected', input.accountId, input.groupPersonId, row.gameId],
                    })),
            )
            await transaction.batch(
                snapshot.preferences
                    .filter(row => !keepPreferences.has(row.gameId))
                    .map(row => ({
                        sql: 'DELETE FROM GroupPersonGamePreference WHERE groupPersonId = ? AND gameId = ?',
                        args: [input.groupPersonId, row.gameId],
                    })),
            )

            // The games that were not on the claimer's shelf yet: their groups hear about these.
            const addedToShelf: Array<number> = []

            if (input.importOwnershipToCollection && input.keepOwnershipGameIds.length > 0) {
                const imported = await transaction.batch(
                    input.keepOwnershipGameIds.map(gameId => ({
                        sql: 'INSERT OR IGNORE INTO OwnedGame (accountId, gameId) VALUES (?, ?)',
                        args: [input.accountId, gameId],
                    })),
                )

                imported.forEach((result, index) => {
                    if (result.rowsAffected === 1) addedToShelf.push(input.keepOwnershipGameIds[index]!)
                })
            }

            await recordInTransaction(transaction, input.activity)
            await transaction.commit()
            return { claimed: true, alreadyClaimed: false, addedToShelf }
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    /** What the group recorded for a person and, while their account is in the group, their own shelf (#461). */
    getGroupPersonOwnership(groupPersonId: number, groupId: number) {
        return this.database.execute({
            sql: `
                SELECT o.gameId, o.status, o.source, o.enteredByAccountId,
                       o.confirmedByAccountId, o.createdAt, o.updatedAt, NULL, NULL
                FROM GroupPersonGameOwnership o
                INNER JOIN GroupPerson gp ON gp.id = o.groupPersonId AND gp.groupId = ?
                WHERE o.groupPersonId = ?
                UNION ALL
                SELECT og.gameId, 'asserted', 'account_collection', gp.accountId,
                       NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, oe.title, oe.languageCode
                FROM GroupPerson gp
                INNER JOIN OwnedGame og ON og.accountId = gp.accountId
                LEFT JOIN GameEdition oe ON oe.id = og.editionId AND oe.gameId = og.gameId
                WHERE gp.id = ? AND gp.groupId = ? AND gp.kind = 'linked' AND ${inGroupSql('gp')}
                  AND NOT EXISTS (
                      SELECT 1
                      FROM GroupPersonGameOwnership existing
                      WHERE existing.groupPersonId = gp.id AND existing.gameId = og.gameId
                  )
                ORDER BY gameId ASC
            `,
            args: [groupId, groupPersonId, groupPersonId, groupId],
        })
    }

    /**
     * What every person of a group owns, in one query: `getGroupPersonOwnership` for all of them, the person's id first.
     * Only the people `getGroupPeople` reads with the same `includeArchived`: an archived person's rows, recorded or
     * from a linked account's shelf, are not read unless archived people are shown (#290).
     */
    getGroupPeopleOwnership(groupId: number, includeArchived = false) {
        const people = includeArchived ? '' : "AND gp.status = 'active'"

        return this.database.execute({
            sql: `
                SELECT o.groupPersonId, o.gameId, o.status, o.source, o.enteredByAccountId,
                       o.confirmedByAccountId, o.createdAt, o.updatedAt, NULL, NULL
                FROM GroupPersonGameOwnership o
                INNER JOIN GroupPerson gp ON gp.id = o.groupPersonId AND gp.groupId = ? ${people}
                UNION ALL
                SELECT gp.id, og.gameId, 'asserted', 'account_collection', gp.accountId,
                       NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, oe.title, oe.languageCode
                FROM GroupPerson gp
                INNER JOIN OwnedGame og ON og.accountId = gp.accountId
                LEFT JOIN GameEdition oe ON oe.id = og.editionId AND oe.gameId = og.gameId
                WHERE gp.groupId = ? AND gp.kind = 'linked' AND ${inGroupSql('gp')} ${people}
                  AND NOT EXISTS (
                      SELECT 1
                      FROM GroupPersonGameOwnership existing
                      WHERE existing.groupPersonId = gp.id AND existing.gameId = og.gameId
                  )
                ORDER BY 1 ASC, 2 ASC
            `,
            args: [groupId, groupId],
        })
    }

    upsertGroupPersonOwnership(
        groupPersonId: number,
        gameId: number,
        enteredByAccountId: number,
        status: GroupPersonGameOwnershipDto['status'],
        activity?: GroupActivityEntry,
    ) {
        return this.database.batch([
            {
                sql: `
                INSERT INTO GroupPersonGameOwnership
                    (groupPersonId, gameId, status, source, enteredByAccountId, updatedAt)
                VALUES (?, ?, ?, 'placeholder_setup', ?, CURRENT_TIMESTAMP)
                ON CONFLICT(groupPersonId, gameId) DO UPDATE SET
                    status = excluded.status,
                    source = excluded.source,
                    enteredByAccountId = excluded.enteredByAccountId,
                    updatedAt = CURRENT_TIMESTAMP
            `,
                args: [groupPersonId, gameId, status, enteredByAccountId],
            },
            ...activityStatements(activity),
        ])
    }

    getGroupPersonPreferences(groupPersonId: number, groupId: number) {
        return this.database.execute({
            sql: `
                SELECT p.gameId, p.preference, p.source, p.enteredByAccountId, p.createdAt, p.updatedAt
                FROM GroupPersonGamePreference p
                INNER JOIN GroupPerson gp ON gp.id = p.groupPersonId AND gp.groupId = ?
                WHERE p.groupPersonId = ?
                ORDER BY p.gameId ASC
            `,
            args: [groupId, groupPersonId],
        })
    }

    /** Every person's game preferences in a group, in one query, the person's id first; archived people as in `getGroupPeopleOwnership`. */
    getGroupPeoplePreferences(groupId: number, includeArchived = false) {
        return this.database.execute({
            sql: `
                SELECT p.groupPersonId, p.gameId, p.preference, p.source, p.enteredByAccountId, p.createdAt, p.updatedAt
                FROM GroupPersonGamePreference p
                INNER JOIN GroupPerson gp ON gp.id = p.groupPersonId AND gp.groupId = ? ${includeArchived ? '' : "AND gp.status = 'active'"}
                ORDER BY p.groupPersonId ASC, p.gameId ASC
            `,
            args: [groupId],
        })
    }

    upsertGroupPersonPreference(
        groupPersonId: number,
        gameId: number,
        enteredByAccountId: number,
        preference: GroupPersonGamePreferenceDto['preference'],
        activity?: GroupActivityEntry,
    ) {
        return this.database.batch([
            {
                sql: `
                INSERT INTO GroupPersonGamePreference
                    (groupPersonId, gameId, preference, source, enteredByAccountId, updatedAt)
                VALUES (?, ?, ?, 'placeholder_setup', ?, CURRENT_TIMESTAMP)
                ON CONFLICT(groupPersonId, gameId) DO UPDATE SET
                    preference = excluded.preference,
                    source = excluded.source,
                    enteredByAccountId = excluded.enteredByAccountId,
                    updatedAt = CURRENT_TIMESTAMP
            `,
                args: [groupPersonId, gameId, preference, enteredByAccountId],
            },
            ...activityStatements(activity),
        ])
    }

    async deleteGroupPersonPreference(groupPersonId: number, groupId: number, gameId: number, activity?: GroupActivityEntry) {
        const [result] = await this.database.batch([
            {
                sql: `
                    DELETE FROM GroupPersonGamePreference
                    WHERE groupPersonId = ?
                      AND gameId = ?
                      AND EXISTS (SELECT 1 FROM GroupPerson WHERE id = ? AND groupId = ?)
                `,
                args: [groupPersonId, gameId, groupPersonId, groupId],
            },
            ...activityStatements(activity, { onlyIfChanged: true }),
        ])

        return { rowsAffected: result?.rowsAffected ?? 0 }
    }

    /**
     * Everyone's games in a group with their retail prices: members (accounts) and the active people
     * without an account, as the group's counts define them. One row per person and game; a person
     * with no games has one row with no game.
     */
    getGroupCollection(groupId: number, locale: string) {
        const resolved = resolvedTitleSql('g.id', locale)

        return this.database.execute({
            sql: `
                WITH owners AS (
                    SELECT a.id AS accountId, NULL AS groupPersonId,
                           COALESCE(NULLIF(a.displayName, ''), a.username) AS displayName, a.avatar, og.gameId
                    FROM GroupMembership gm
                    JOIN Account a ON a.id = gm.accountId AND a.isDeleted = 0
                    LEFT JOIN OwnedGame og ON og.accountId = a.id
                    WHERE gm.groupId = ?
                    UNION ALL
                    SELECT NULL, gp.id, gp.displayName, gp.avatar, o.gameId
                    FROM GroupPerson gp
                    LEFT JOIN GroupPersonGameOwnership o ON o.groupPersonId = gp.id AND o.status = 'asserted'
                    WHERE gp.groupId = ? AND gp.kind = 'placeholder' AND gp.status = 'active'
                )
                SELECT owners.accountId, owners.groupPersonId, owners.displayName, owners.avatar,
                       g.id, g.imageUrl, g.gameAvgDuration, g.minPlayers, g.maxPlayers, ${resolved.title}, ${resolved.language}, g.retailPriceCents
                FROM owners
                LEFT JOIN Game g ON g.id = owners.gameId
                ORDER BY owners.accountId IS NULL, owners.displayName COLLATE NOCASE, owners.accountId, owners.groupPersonId,
                         ${resolved.title} COLLATE NOCASE
            `,
            args: [groupId, groupId],
        })
    }

    /**
     * Standings, play counts and never-played games from the group's completed
     * game nights: four reads for the whole group, however many people it has.
     */
    async getGroupInsights(groupId: number, locale: string) {
        const resolved = resolvedTitleSql('g.id', locale)
        // Who played what, once per person: a group person linked to an account counts as the account.
        const completedPlays = `
            WITH completed AS (SELECT id FROM Meet WHERE groupId = ? AND status = 'completed'),
            plays AS (
                SELECT mag.meetId, mag.gameId, -1 AS playOrder, mag.accountId, NULL AS personId
                FROM MeetAccountGame mag JOIN completed c ON c.id = mag.meetId
                WHERE NOT EXISTS (SELECT 1 FROM MeetPlay WHERE meetId = mag.meetId)
                UNION
                SELECT mpg.meetId, mpg.gameId, -1, gp.accountId, CASE WHEN gp.accountId IS NULL THEN gp.id END
                FROM MeetPersonGame mpg JOIN completed c ON c.id = mpg.meetId JOIN GroupPerson gp ON gp.id = mpg.groupPersonId
                WHERE NOT EXISTS (SELECT 1 FROM MeetPlay WHERE meetId = mpg.meetId)
                UNION
                SELECT mp.meetId, mp.gameId, mp.position, CAST(p.value AS INTEGER), NULL
                FROM MeetPlay mp JOIN completed c ON c.id = mp.meetId, json_each(mp.details, '$.participantIds') p
                UNION
                SELECT mp.meetId, mp.gameId, mp.position, gp.accountId, CASE WHEN gp.accountId IS NULL THEN gp.id END
                FROM MeetPlay mp JOIN completed c ON c.id = mp.meetId, json_each(mp.details, '$.participantPersonIds') p
                JOIN GroupPerson gp ON gp.id = CAST(p.value AS INTEGER)
            ),
            wins AS (
                SELECT DISTINCT r.meetId, r.gameId, -1 AS playOrder, COALESCE(r.accountId, gp.accountId) AS accountId,
                    CASE WHEN COALESCE(r.accountId, gp.accountId) IS NULL THEN r.groupPersonId END AS personId
                FROM MeetGameResult r JOIN completed c ON c.id = r.meetId LEFT JOIN GroupPerson gp ON gp.id = r.groupPersonId
                WHERE r.isWinner = 1 AND NOT EXISTS (SELECT 1 FROM MeetPlay WHERE meetId = r.meetId)
                UNION
                SELECT mp.meetId, mp.gameId, mp.position, COALESCE(json_extract(r.value, '$.accountId'), gp.accountId),
                    CASE WHEN COALESCE(json_extract(r.value, '$.accountId'), gp.accountId) IS NULL THEN gp.id END
                FROM MeetPlay mp JOIN completed c ON c.id = mp.meetId, json_each(mp.details, '$.results') r
                LEFT JOIN GroupPerson gp ON gp.id = json_extract(r.value, '$.groupPersonId')
                WHERE json_extract(r.value, '$.isWinner') = 1
            )`
        const gameColumns = `g.id, g.imageUrl, g.gameAvgDuration, g.minPlayers, g.maxPlayers, ${resolved.title}, ${resolved.language}`

        const [totals, standings, mostPlayed, neverPlayed] = await Promise.all([
            this.database.execute({
                sql: `${completedPlays}
                    SELECT
                        (SELECT COUNT(*) FROM completed),
                        (SELECT COUNT(*) FROM (SELECT mp.meetId, mp.position FROM MeetPlay mp JOIN completed c ON c.id = mp.meetId UNION ALL SELECT mg.meetId, -1 FROM MeetGame mg JOIN completed c ON c.id = mg.meetId WHERE mg.gameStatus = 'played' AND NOT EXISTS (SELECT 1 FROM MeetPlay WHERE meetId = mg.meetId))),
                        (SELECT COUNT(*) FROM (SELECT DISTINCT meetId, gameId, playOrder FROM wins))`,
                args: [groupId],
            }),
            this.database.execute({
                sql: `${completedPlays},
                    standings AS (
                        SELECT p.accountId, p.personId, COUNT(DISTINCT p.meetId) AS sessions, COUNT(*) AS gamesPlayed
                        FROM plays p
                        GROUP BY p.accountId, p.personId
                    ),
                    win_counts AS (
                        SELECT accountId, personId, COUNT(*) AS wins FROM wins GROUP BY accountId, personId
                    )
                    SELECT
                        s.accountId,
                        gp.id,
                        COALESCE(${PERSON_NAME}, NULLIF(a.displayName, ''), a.username) AS displayName,
                        COALESCE(${PERSON_AVATAR}, a.avatar),
                        s.sessions,
                        s.gamesPlayed,
                        COALESCE(w.wins, 0) AS wins
                    FROM standings s
                    LEFT JOIN win_counts w ON w.accountId IS s.accountId AND w.personId IS s.personId
                    LEFT JOIN Account a ON a.id = s.accountId
                    LEFT JOIN GroupPerson gp ON gp.groupId = ?
                        AND ((s.accountId IS NOT NULL AND gp.accountId = s.accountId) OR (s.accountId IS NULL AND gp.id = s.personId))
                    ORDER BY wins DESC, s.gamesPlayed DESC, displayName COLLATE NOCASE`,
                args: [groupId, groupId],
            }),
            this.database.execute({
                sql: `
                    SELECT ${gameColumns}, COUNT(*) AS sessions, MAX(datetime(m.meetDate)) AS lastPlayedAt
                    FROM MeetGame mg
                    JOIN Meet m ON m.id = mg.meetId AND m.groupId = ? AND m.status = 'completed'
                    JOIN Game g ON g.id = mg.gameId
                    WHERE mg.gameStatus = 'played'
                    GROUP BY g.id
                    ORDER BY sessions DESC, lastPlayedAt DESC
                    LIMIT 5`,
                args: [groupId],
            }),
            this.database.execute({
                sql: `
                    WITH shelf AS (
                        SELECT og.gameId
                        FROM OwnedGame og
                        JOIN GroupMembership gm ON gm.accountId = og.accountId AND gm.groupId = ?
                        UNION
                        SELECT gpo.gameId
                        FROM GroupPersonGameOwnership gpo
                        JOIN GroupPerson gp ON gp.id = gpo.groupPersonId AND gp.groupId = ? AND ${countsForGroupSql('gp')}
                        WHERE gpo.status = 'asserted'
                    )
                    SELECT ${gameColumns}, COUNT(*) OVER () AS total, r.rating, COALESCE(r.ratings, 0) AS ratings
                    FROM shelf s
                    JOIN Game g ON g.id = s.gameId
                    -- How the group's members rate it (0–10), so the games the group loves come first (#390).
                    LEFT JOIN (
                        SELECT gr.gameId, AVG(gr.review) AS rating, COUNT(*) AS ratings
                        FROM GameReview gr
                        JOIN GroupMembership gm ON gm.accountId = gr.accountId AND gm.groupId = ?
                        GROUP BY gr.gameId
                    ) r ON r.gameId = s.gameId
                    WHERE NOT EXISTS (
                        SELECT 1
                        FROM MeetGame mg
                        JOIN Meet m ON m.id = mg.meetId AND m.groupId = ? AND m.status = 'completed'
                        WHERE mg.gameId = s.gameId AND mg.gameStatus = 'played'
                    )
                    ORDER BY r.rating IS NULL, r.rating DESC, ${resolved.title} COLLATE NOCASE
                    LIMIT 12`,
                args: [groupId, groupId, groupId, groupId],
            }),
        ])

        return { totals, standings, mostPlayed, neverPlayed }
    }

    getGroupAcquisitionBoard(groupId: number, locale: string) {
        const resolved = resolvedTitleSql('g.id', locale)

        return this.database.execute({
            sql: `
                SELECT
                    g.id,
                    g.imageUrl,
                    g.gameAvgDuration,
                    g.minPlayers,
                    g.maxPlayers,
                    ${resolved.title},
                    ${resolved.language},
                    (
                        SELECT MIN(ggi_first.createdAt)
                        FROM GroupGameInterest ggi_first
                        WHERE ggi_first.groupId = ? AND ggi_first.gameId = g.id
                    ) AS firstInterestedAt,
                    a.id,
                    a.username,
                    a.displayName,
                    a.avatar,
                    (
                        SELECT COUNT(DISTINCT ggi_count.accountId)
                        FROM GroupGameInterest ggi_count
                        WHERE ggi_count.groupId = ? AND ggi_count.gameId = g.id
                    ) AS interestCount,
                    (
                        SELECT COUNT(DISTINCT gp.id)
                        FROM GroupPerson gp
                        WHERE gp.groupId = ? AND ${countsForGroupSql('gp')}
                          AND (
                              EXISTS (
                                  SELECT 1
                                  FROM OwnedGame og
                                  WHERE og.accountId = gp.accountId AND og.gameId = g.id
                              )
                              OR EXISTS (
                                  SELECT 1
                                  FROM GroupPersonGameOwnership gpo
                                  WHERE gpo.groupPersonId = gp.id AND gpo.gameId = g.id AND gpo.status = 'asserted'
                              )
                          )
                    ) AS ownerCount,
                    gad.status,
                    gad.decidedAt,
                    decisionAccount.id,
                    decisionAccount.username,
                    decisionAccount.displayName,
                    decisionAccount.avatar
                FROM GroupGameInterest ggi
                INNER JOIN Game g ON g.id = ggi.gameId
                INNER JOIN Account a ON a.id = ggi.accountId
                LEFT JOIN GroupAcquisitionDecision gad ON gad.groupId = ggi.groupId AND gad.gameId = ggi.gameId
                LEFT JOIN Account decisionAccount ON decisionAccount.id = gad.decidedBy AND decisionAccount.isDeleted = 0
                WHERE ggi.groupId = ?
                    AND NOT EXISTS (
                        SELECT 1
                        FROM OwnedGame ownedByGroupMember
                        INNER JOIN GroupMembership groupMember ON groupMember.accountId = ownedByGroupMember.accountId
                        WHERE groupMember.groupId = ggi.groupId AND ownedByGroupMember.gameId = ggi.gameId
                    )
                    AND NOT EXISTS (
                        SELECT 1
                        FROM GroupPersonGameOwnership ownedByGroupPerson
                        INNER JOIN GroupPerson groupPerson ON groupPerson.id = ownedByGroupPerson.groupPersonId
                        WHERE groupPerson.groupId = ggi.groupId
                          AND ${countsForGroupSql('groupPerson')}
                          AND ownedByGroupPerson.gameId = ggi.gameId
                          AND ownedByGroupPerson.status = 'asserted'
                    )
                ORDER BY firstInterestedAt ASC, g.id ASC, a.displayName ASC
            `,
            args: [groupId, groupId, groupId, groupId],
        })
    }

    addGroupGameInterest(groupId: number, accountId: number, body: GroupGameInterestBody) {
        return this.database.execute({
            sql: `
                INSERT OR IGNORE INTO GroupGameInterest (groupId, accountId, gameId)
                SELECT ?, ?, ?
                WHERE NOT EXISTS (
                    SELECT 1
                    FROM OwnedGame ownedByGroupMember
                    INNER JOIN GroupMembership groupMember ON groupMember.accountId = ownedByGroupMember.accountId
                    WHERE groupMember.groupId = ? AND ownedByGroupMember.gameId = ?
                )
                AND NOT EXISTS (
                    SELECT 1
                    FROM GroupPersonGameOwnership ownedByGroupPerson
                    INNER JOIN GroupPerson groupPerson ON groupPerson.id = ownedByGroupPerson.groupPersonId
                    WHERE groupPerson.groupId = ?
                      AND ${countsForGroupSql('groupPerson')}
                      AND ownedByGroupPerson.gameId = ?
                      AND ownedByGroupPerson.status = 'asserted'
                )
            `,
            args: [groupId, accountId, body.gameId, groupId, body.gameId, groupId, body.gameId],
        })
    }

    async addGroupGameInterestAndReopenDecision(groupId: number, accountId: number, gameId: number): Promise<{ rowsAffected: number }> {
        const transaction = await this.database.transaction('write')

        try {
            const interest = await transaction.execute({
                sql: `
                    INSERT OR IGNORE INTO GroupGameInterest (groupId, accountId, gameId)
                    SELECT ?, ?, ?
                WHERE NOT EXISTS (
                    SELECT 1
                    FROM OwnedGame ownedByGroupMember
                    INNER JOIN GroupMembership groupMember ON groupMember.accountId = ownedByGroupMember.accountId
                    WHERE groupMember.groupId = ? AND ownedByGroupMember.gameId = ?
                )
                AND NOT EXISTS (
                    SELECT 1
                    FROM GroupPersonGameOwnership ownedByGroupPerson
                    INNER JOIN GroupPerson groupPerson ON groupPerson.id = ownedByGroupPerson.groupPersonId
                    WHERE groupPerson.groupId = ?
                      AND ${countsForGroupSql('groupPerson')}
                      AND ownedByGroupPerson.gameId = ?
                      AND ownedByGroupPerson.status = 'asserted'
                )
            `,
                args: [groupId, accountId, gameId, groupId, gameId, groupId, gameId],
            })

            if (interest.rowsAffected === 1) {
                await transaction.execute({
                    sql: `
                        UPDATE GroupAcquisitionDecision
                        SET status = 'open', decidedBy = NULL, decidedAt = NULL, note = NULL
                        WHERE groupId = ? AND gameId = ? AND status = 'not_now'
                    `,
                    args: [groupId, gameId],
                })
            }

            await transaction.commit()
            return { rowsAffected: interest.rowsAffected }
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    upsertGroupAcquisitionDecision(
        groupId: number,
        gameId: number,
        decidedBy: number,
        status: 'open' | 'planned' | 'not_now',
        note: string | null,
    ) {
        return this.database.execute({
            sql: `
                INSERT INTO GroupAcquisitionDecision (groupId, gameId, status, decidedBy, note)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(groupId, gameId) DO UPDATE SET
                    status = excluded.status,
                    decidedBy = excluded.decidedBy,
                    decidedAt = CURRENT_TIMESTAMP,
                    note = excluded.note
            `,
            args: [groupId, gameId, status, decidedBy, note],
        })
    }

    reopenGroupAcquisitionDecision(groupId: number, gameId: number) {
        return this.database.execute({
            sql: `
                UPDATE GroupAcquisitionDecision
                SET status = 'open', decidedBy = NULL, decidedAt = NULL, note = NULL
                WHERE groupId = ? AND gameId = ? AND status = 'not_now'
            `,
            args: [groupId, gameId],
        })
    }

    removeGroupGameInterest(groupId: number, accountId: number, gameId: number) {
        return this.database.execute({
            sql: 'DELETE FROM GroupGameInterest WHERE groupId = ? AND accountId = ? AND gameId = ?',
            args: [groupId, accountId, gameId],
        })
    }

    async createGroupMembership(groupDto: CreateGroupMembershipBody) {
        await this.database.execute({
            sql: 'INSERT INTO GroupMembership (accountId, groupId) VALUES (?, ?)',
            args: [groupDto.accountId, groupDto.groupId],
        })
    }

    /** Leaving or being removed: the membership goes, history stays (ADR-0018). `left` is false when they were not a member. */
    async leaveGroup(accountId: number, groupId: number, activity?: GroupActivityEntry): Promise<{ left: boolean }> {
        const transaction = await this.database.transaction('write')

        try {
            const membership = await transaction.execute({
                sql: 'SELECT 1 FROM GroupMembership WHERE accountId = ? AND groupId = ?',
                args: [accountId, groupId],
            })
            const left = membership.rows.length > 0

            await departGroup(transaction, accountId, groupId)
            // Someone who was not a member did not leave: no history entry.
            if (left) await recordInTransaction(transaction, activity)
            await transaction.commit()
            return { left }
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    deleteAllGroupMembershipByGroupId(groupId: number) {
        return this.database.execute({
            sql: 'DELETE FROM GroupMembership WHERE groupId = ?',
            args: [groupId],
        })
    }
}
