import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'

import { CacheKeyParam } from './cache.type.js'
import { CreateGameProposalBody } from './game-proposal.type.js'
import { CreateGroupPersonBody, UpdateGroupPersonBody } from './group-person.type.js'
import { CreateGroupRequestBody, LegacyCreateGroupParams } from './group.type.js'
import { CreatePlaySessionBody, UpdateSessionShortlistBody } from './session.type.js'
import { CreateTagCategoryDto } from './tag-category.type.js'
import { CreateTagDto } from './tag.type.js'
import { UpdateUserBody, UserUpdateGamesBody } from './user.type.js'

describe('request boundary limits', () => {
    async function validationErrors<T extends object>(type: new () => T, value: object) {
        return validate(plainToInstance(type, value))
    }

    it('bounds proposal text', async () => {
        const proposalErrors = await validationErrors(CreateGameProposalBody, {
            title: 'a'.repeat(201),
        })

        expect(proposalErrors.map(error => error.property)).toContain('title')
    })

    it('bounds every display name to 20 characters', async () => {
        for (const type of [UpdateUserBody, CreateGroupPersonBody, UpdateGroupPersonBody] as Array<new () => object>) {
            expect(await validationErrors(type, { displayName: 'a'.repeat(20) })).toEqual([])
            expect((await validationErrors(type, { displayName: 'a'.repeat(21) })).map(error => error.property)).toContain('displayName')
        }
    })

    it.each([
        ['a group', CreateGroupRequestBody, 'name', {}],
        ['a person', CreateGroupPersonBody, 'displayName', {}],
        ['a renamed person', UpdateGroupPersonBody, 'displayName', {}],
        ['an account', UpdateUserBody, 'displayName', {}],
        ['a tag', CreateTagDto, 'name', { categoryId: 1 }],
        ['a tag category', CreateTagCategoryDto, 'name', {}],
    ] as const)('refuses only spaces as the name of %s, and takes the ones around it off', async (_, type, field, rest) => {
        const body = (name: string) => plainToInstance(type as new () => object, { ...rest, [field]: name })
        const saved = body('  Ana  ')

        expect(saved).toMatchObject({ [field]: 'Ana' })
        expect(await validate(saved)).toEqual([])
        expect((await validate(body('   '))).map(error => error.property)).toEqual([field])
    })

    it('bounds bulk collection updates', async () => {
        const collectionErrors = await validationErrors(UserUpdateGamesBody, {
            gamesToAdd: Array.from({ length: 1001 }, (_, index) => index + 1),
            gamesToRemove: [],
        })

        expect(collectionErrors.map(error => error.property)).toContain('gamesToAdd')
    })

    it('bounds session collections without rejecting the intentional empty shortlist', async () => {
        const shortlistErrors = await validationErrors(UpdateSessionShortlistBody, {
            plannedGameIds: Array.from({ length: 101 }, (_, index) => index + 1),
        })
        const sessionErrors = await validationErrors(CreatePlaySessionBody, {
            groupId: 1,
            sessionDate: '2026-09-13T19:30:00.000Z',
            timezone: 'Europe/Madrid',
            attendeeIds: [1],
            games: Array.from({ length: 101 }, (_, index) => ({ gameId: index + 1, participantIds: [1] })),
        })

        expect(shortlistErrors.map(error => error.property)).toContain('plannedGameIds')
        expect(sessionErrors.map(error => error.property)).toContain('games')
    })

    it('bounds the deprecated URL-based group creation parameters', async () => {
        const errors = await validationErrors(LegacyCreateGroupParams, {
            userId: '7',
            groupName: 'a'.repeat(101),
        })

        expect(errors.map(error => error.property)).toContain('groupName')
        expect(errors.map(error => error.property)).not.toContain('userId')
    })

    it('bounds operational cache key parameters', async () => {
        const errors = await validationErrors(CacheKeyParam, { key: 'a'.repeat(257) })

        expect(errors.map(error => error.property)).toContain('key')
    })
})
