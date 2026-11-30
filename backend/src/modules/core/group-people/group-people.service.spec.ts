import { ForbiddenException } from '@nestjs/common'

import { fakeDatabase } from '../../../../test/fake-database.js'

import { GroupPeopleService } from './group-people.service.js'

import type { GameTitlesService } from '../game-titles/game-titles.service.js'
import type { ActivityNotifier } from '../notifications/activity-notifier.service.js'
import type { Mock } from 'vitest'

describe('GroupPeopleService participant boundaries', () => {
    const personRow = [21, 12, null, 'placeholder', 'active', 'Ana', null, '2026-09-26', '2026-09-26', null]

    function createService(overrides: Record<string, Mock> = {}) {
        const databaseService = {
            getGroupMembershipById: vi.fn().mockResolvedValue({ rows: [[1, 12]] }),
            getGroupById: vi.fn().mockResolvedValue({ rows: [[12, null, 7]] }),
            getUserById: vi
                .fn()
                .mockResolvedValue({ rows: [{ id: 7, email: 'friend@example.com', username: 'friend', displayName: 'Friend' }] }),
            getClaimableGroupPersonIds: vi.fn().mockResolvedValue({ rows: [[21]] }),
            getGroupPersonGameCatalog: vi.fn().mockResolvedValue({ rows: [[42, 'image', 60, 2, 4, 'Catán', 'es']] }),
            getGroupPeople: vi.fn().mockResolvedValue({ rows: [personRow] }),
            getGroupPersonOwnership: vi.fn().mockResolvedValue({ rows: [[42, 'asserted', 'placeholder_setup', 7, null, 'a', 'b']] }),
            getGroupPersonPreferences: vi.fn().mockResolvedValue({ rows: [[42, 'favorite', 'placeholder_setup', 7, 'a', 'b']] }),
            // Group-wide reads put the person first; 99 is someone the workspace did not list.
            getGroupPeopleOwnership: vi.fn().mockResolvedValue({
                rows: [
                    [21, 42, 'asserted', 'placeholder_setup', 7, null, 'a', 'b', null, null],
                    [99, 43, 'asserted', 'placeholder_setup', 7, null, 'a', 'b', null, null],
                ],
            }),
            getGroupPeoplePreferences: vi.fn().mockResolvedValue({ rows: [[21, 42, 'favorite', 'placeholder_setup', 7, 'a', 'b']] }),
            getGroupPersonById: vi.fn().mockResolvedValue({ rows: [personRow] }),
            getGameById: vi.fn().mockResolvedValue({ rows: [[42]] }),
            claimGroupPerson: vi.fn().mockResolvedValue({ claimed: true, alreadyClaimed: false, addedToShelf: [] }),
            getLinkedGroupPersonByAccount: vi.fn().mockResolvedValue({ rows: [] }),
            createLinkedGroupPerson: vi.fn().mockResolvedValue({ lastInsertRowid: 22 }),
            ...overrides,
        } as Record<string, Mock>

        const activityNotifier = {
            groupPersonEntryChanged: vi.fn().mockResolvedValue(undefined),
            shelfChanged: vi.fn().mockResolvedValue(undefined),
        }

        const gameTitlesService = {
            getTitlesByLanguage: vi.fn().mockResolvedValue(new Map([[42, { en: 'Catan', es: 'Catán' }]])),
        }

        return {
            service: new GroupPeopleService(
                fakeDatabase(databaseService),
                activityNotifier as unknown as ActivityNotifier,
                gameTitlesService as unknown as GameTitlesService,
            ),
            databaseService,
            activityNotifier,
        }
    }

    it('marks as claimable only the placeholders an invitation suggested to the signed-in account', async () => {
        const { service, databaseService } = createService()

        await expect(service.getWorkspace(7, 12)).resolves.toEqual([
            expect.objectContaining({
                claimable: true,
                person: expect.objectContaining({ id: 21, kind: 'placeholder' }),
                ownership: [expect.objectContaining({ gameId: 42, status: 'asserted', enteredByAccountId: 7, copyTitle: null })],
                preferences: [expect.objectContaining({ gameId: 42, preference: 'favorite' })],
            }),
        ])
        expect(databaseService.getClaimableGroupPersonIds).toHaveBeenCalledWith(12, 7)
        // One read per kind for the whole group, never one per person (#251).
        expect(databaseService.getGroupPeopleOwnership).toHaveBeenCalledWith(12, false)
        expect(databaseService.getGroupPeoplePreferences).toHaveBeenCalledWith(12, false)
        expect(databaseService.getGroupPersonOwnership).not.toHaveBeenCalled()
        expect(databaseService.getGroupPersonPreferences).not.toHaveBeenCalled()
    })

    it('reads ownership and preferences for the same people it lists, archived ones only when asked (#290)', async () => {
        const { service, databaseService } = createService()

        await service.getWorkspace(7, 12, true)

        expect(databaseService.getGroupPeople).toHaveBeenCalledWith(12, true)
        expect(databaseService.getGroupPeopleOwnership).toHaveBeenCalledWith(12, true)
        expect(databaseService.getGroupPeoplePreferences).toHaveBeenCalledWith(12, true)
    })

    it('returns a group-scoped catalog with every edition, so the app can filter it on any title', async () => {
        const { service, databaseService } = createService()

        await expect(service.getCatalog(7, 12, 'es', 'catan')).resolves.toEqual([
            expect.objectContaining({ id: 42, title: 'Catán', titleLanguage: 'es', titleTranslations: { en: 'Catan', es: 'Catán' } }),
        ])
        expect(databaseService.getGroupPersonGameCatalog).toHaveBeenCalledWith('catan', 'es')
    })

    it('searches the catalog the way titles are stored, and finds nothing for punctuation alone', async () => {
        const { service, databaseService } = createService()

        await service.getCatalog(7, 12, 'en', '  Love Letter ')
        expect(databaseService.getGroupPersonGameCatalog).toHaveBeenCalledWith('love-letter', 'en')

        databaseService.getGroupPersonGameCatalog?.mockClear()
        await expect(service.getCatalog(7, 12, 'en', '%%')).resolves.toEqual([])
        expect(databaseService.getGroupPersonGameCatalog).not.toHaveBeenCalled()
    })

    it('claims as the authenticated account and never trusts claim selections as identity', async () => {
        const { service, databaseService } = createService()

        await expect(service.claim(7, 12, 21, { ownershipGameIds: [42, 999], preferenceGameIds: [42] })).resolves.toEqual({
            success: true,
            alreadyClaimed: false,
        })
        expect(databaseService.claimGroupPerson).toHaveBeenCalledWith({
            groupId: 12,
            groupPersonId: 21,
            accountId: 7,
            keepOwnershipGameIds: [42],
            keepPreferenceGameIds: [42],
            importOwnershipToCollection: false,
            activity: { groupId: 12, actorAccountId: 7, type: 'person_claimed', groupPersonId: 21 },
        })
    })

    it("tells the claimer's groups about the games that went onto their shelf", async () => {
        const { service, activityNotifier } = createService({
            claimGroupPerson: vi.fn().mockResolvedValue({ claimed: true, alreadyClaimed: false, addedToShelf: [42] }),
        })

        await service.claim(7, 12, 21, { importOwnershipToCollection: true })
        expect(activityNotifier.shelfChanged).toHaveBeenCalledWith(7, { added: [42] })
    })

    it('rejects a non-member before reading or mutating participant data', async () => {
        const { service, databaseService } = createService({ getGroupMembershipById: vi.fn().mockResolvedValue({ rows: [] }) })

        await expect(service.claim(99, 12, 21, {})).rejects.toBeInstanceOf(ForbiddenException)
        expect(databaseService.getUserById).not.toHaveBeenCalled()
        expect(databaseService.claimGroupPerson).not.toHaveBeenCalled()
    })

    it('makes joining as a new person idempotent', async () => {
        const existing = { ...personRow, 2: 7, 3: 'linked', 5: 'Friend' }
        const { service, databaseService } = createService({
            getLinkedGroupPersonByAccount: vi.fn().mockResolvedValue({ rows: [existing] }),
        })

        await expect(service.joinAsNewPerson(7, 12)).resolves.toEqual(expect.objectContaining({ id: 21, kind: 'linked' }))
        expect(databaseService.createLinkedGroupPerson).not.toHaveBeenCalled()
    })

    it('names a newly joined person after the account, with its avatar', async () => {
        const avatar = JSON.stringify({ backgroundColor: '#000', iconName: null, emoji: '🎲', type: 'emoji', initials: '' })
        const { service, databaseService } = createService({
            getUserById: vi
                .fn()
                .mockResolvedValue({ rows: [{ id: 7, email: 'friend@example.com', username: 'friend', displayName: 'Friend', avatar }] }),
        })

        await service.joinAsNewPerson(7, 12)

        // It used to read rows instead of columns and name the person "undefined".
        expect(databaseService.createLinkedGroupPerson).toHaveBeenCalledWith(12, 7, 'Friend', avatar)
    })

    it('falls back to the username when the account has no display name', async () => {
        const { service, databaseService } = createService({
            getUserById: vi
                .fn()
                .mockResolvedValue({ rows: [{ id: 7, email: 'friend@example.com', username: 'friend', displayName: '', avatar: null }] }),
        })

        await service.joinAsNewPerson(7, 12)

        expect(databaseService.createLinkedGroupPerson).toHaveBeenCalledWith(12, 7, 'friend', null)
    })

    describe('games and preferences (ADR-0020)', () => {
        it('lets any member, not only the owner, say what a group person owns, with a history entry', async () => {
            const { service, databaseService } = createService({ upsertGroupPersonOwnership: vi.fn().mockResolvedValue([]) })

            await expect(service.updateOwnership(8, 12, 21, { gameId: 42, status: 'rejected' })).resolves.toEqual({ success: true })
            expect(databaseService.upsertGroupPersonOwnership).toHaveBeenCalledWith(21, 42, 8, 'rejected', {
                groupId: 12,
                actorAccountId: 8,
                type: 'person_game_set',
                groupPersonId: 21,
                gameId: 42,
                data: { status: 'rejected', previousStatus: 'asserted' },
            })
        })

        it('tells the member who entered a game when someone else changes it', async () => {
            const { service, activityNotifier } = createService({ upsertGroupPersonOwnership: vi.fn().mockResolvedValue([]) })

            await service.updateOwnership(8, 12, 21, { gameId: 42, status: 'rejected' })

            expect(activityNotifier.groupPersonEntryChanged).toHaveBeenCalledWith({
                groupId: 12,
                actorAccountId: 8,
                enteredByAccountId: 7,
                groupPersonId: 21,
                gameId: 42,
                change: 'not_owned',
            })
        })

        it('writes nothing when the status does not change', async () => {
            const { service, databaseService, activityNotifier } = createService({ upsertGroupPersonOwnership: vi.fn() })

            await service.updateOwnership(8, 12, 21, { gameId: 42, status: 'asserted' })

            expect(databaseService.upsertGroupPersonOwnership).not.toHaveBeenCalled()
            expect(activityNotifier.groupPersonEntryChanged).not.toHaveBeenCalled()
        })

        it('records a new preference with no previous one, and hands it to the notifier with nobody who entered it', async () => {
            const { service, databaseService, activityNotifier } = createService({
                upsertGroupPersonPreference: vi.fn().mockResolvedValue([]),
            })

            await service.updatePreference(8, 12, 21, { gameId: 43, preference: 'avoid' })

            expect(databaseService.upsertGroupPersonPreference).toHaveBeenCalledWith(21, 43, 8, 'avoid', {
                groupId: 12,
                actorAccountId: 8,
                type: 'person_preference_set',
                groupPersonId: 21,
                gameId: 43,
                data: { preference: 'avoid', previousPreference: null },
            })
            // The notifier still tells the person themselves, if they have an account (#390).
            expect(activityNotifier.groupPersonEntryChanged).toHaveBeenCalledWith({
                groupId: 12,
                actorAccountId: 8,
                enteredByAccountId: null,
                groupPersonId: 21,
                gameId: 43,
                change: 'preference',
            })
        })

        it('records a removed preference with what it was', async () => {
            const { service, databaseService } = createService({
                deleteGroupPersonPreference: vi.fn().mockResolvedValue({ rowsAffected: 1 }),
            })

            await service.deletePreference(8, 12, 21, 42)

            expect(databaseService.deleteGroupPersonPreference).toHaveBeenCalledWith(21, 12, 42, {
                groupId: 12,
                actorAccountId: 8,
                type: 'person_preference_removed',
                groupPersonId: 21,
                gameId: 42,
                data: { previousPreference: 'favorite' },
            })
        })

        it('still refuses someone outside the group', async () => {
            const { service, databaseService } = createService({
                getGroupMembershipById: vi.fn().mockResolvedValue({ rows: [] }),
                upsertGroupPersonOwnership: vi.fn(),
            })

            await expect(service.updateOwnership(99, 12, 21, { gameId: 42, status: 'rejected' })).rejects.toBeInstanceOf(ForbiddenException)
            expect(databaseService.upsertGroupPersonOwnership).not.toHaveBeenCalled()
        })
    })
})
