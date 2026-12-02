import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

import { createClient, type Client } from '@libsql/client'
import { INestApplication } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import request from 'supertest'

import { AppModule } from './../src/app.module.js'
import { ApiErrorFilter } from './../src/common/http/api-error.filter.js'
import { ClerkTokenVerifier } from './../src/modules/common/auth/clerk-token-verifier.js'
import { ArtworkDownloader } from './../src/modules/core/artwork/artwork-downloader.js'
import { FakeArtworkDownloader } from './fake-artwork-downloader.js'
import { FakeClerkTokenVerifier, sessionFor } from './fake-clerk-token-verifier.js'
import { removeTestDatabase } from './remove-test-database.js'

const repositoryRoot = resolve(__dirname, '../..')
const testDatabasePath = resolve(__dirname, 'game-proposal.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

describe('proposing a game (e2e)', () => {
    let app: INestApplication
    let database: Client

    beforeAll(async () => {
        rmSync(testDatabasePath, { force: true })
        const schema = readFileSync(resolve(repositoryRoot, 'database/schema/schema.sql'), 'utf8')

        execFileSync('sqlite3', [testDatabasePath], { input: schema, encoding: 'utf8' })
        execFileSync(process.execPath, [resolve(repositoryRoot, 'database/scripts/migrate.mjs')], {
            cwd: repositoryRoot,
            env: { ...process.env, TURSO_DATABASE_URL: `file:${testDatabasePath}`, TURSO_AUTH_TOKEN: '', MIGRATION_BASELINE: '0005' },
            encoding: 'utf8',
        })
        execFileSync('sqlite3', [testDatabasePath], {
            input: `
                INSERT INTO Account (id, email, username, avatar, displayName, clerkUserId, isAdmin, isDeleted)
                VALUES
                    (1, 'admin@example.test', 'admin', ${avatar}, 'Admin', 'user_admin', 1, 0),
                    (2, 'proposer@example.test', 'proposer', ${avatar}, 'Proposer', 'user_proposer', 0, 0),
                    (3, 'second-admin@example.test', 'second_admin', ${avatar}, 'Second admin', 'user_second_admin', 1, 0),
                    (4, 'member@example.test', 'member', ${avatar}, 'Member', 'user_member', 0, 0),
                    (5, 'gone-admin@example.test', 'gone_admin', ${avatar}, 'Gone admin', 'user_gone_admin', 1, 1);
            `,
            encoding: 'utf8',
        })

        process.env.NODE_ENV = 'test'
        process.env.TURSO_DATABASE_URL = `file:${testDatabasePath}`
        process.env.TURSO_AUTH_TOKEN = ''
        process.env.UPSTASH_REDIS_REST_DISABLE = 'true'

        const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
            .overrideProvider(ClerkTokenVerifier)
            .useValue(new FakeClerkTokenVerifier())
            .overrideProvider(ArtworkDownloader)
            .useValue(new FakeArtworkDownloader())
            .compile()

        app = moduleFixture.createNestApplication()
        // As in production (main.ts), so the error bodies here are the ones the app reads.
        app.useGlobalFilters(new ApiErrorFilter())
        await app.init()
        database = createClient({ url: `file:${testDatabasePath}` })
    })

    afterAll(async () => {
        await app?.close()
        database?.close()
        removeTestDatabase(testDatabasePath)
    })

    const asProposer = { Authorization: `Bearer ${sessionFor('user_proposer')}` }
    const asAdmin = { Authorization: `Bearer ${sessionFor('user_admin')}` }

    async function propose(title: string, addTo?: 'shelf' | 'wishlist'): Promise<number> {
        const response = await request(app.getHttpServer())
            .post('/profile/users/2/proposals')
            .set(asProposer)
            .send({ title, minPlayers: 2, maxPlayers: 4, gameAvgDuration: 30, ...(addTo ? { addTo } : {}) })
            .expect(201)

        expect(response.body).toEqual(expect.objectContaining({ title, status: 'pending', addTo: addTo ?? null }))
        return Number(response.body.id)
    }

    async function notificationsFor(type: string, proposalId: number) {
        const result = await database.execute({
            sql: "SELECT accountId, data FROM Notification WHERE type = ? AND json_extract(data, '$.proposalId') = ? ORDER BY accountId",
            args: [type, proposalId],
        })

        return result.rows.map(row => ({ accountId: Number(row.accountId), data: JSON.parse(String(row.data)) as Record<string, unknown> }))
    }

    it('trims the title and refuses one of only spaces', async () => {
        const send = (title: string) =>
            request(app.getHttpServer())
                .post('/profile/users/2/proposals')
                .set(asProposer)
                .send({ title, minPlayers: 2, maxPlayers: 4, gameAvgDuration: 30 })

        await send('   ').expect(400)
        expect((await send('  Hive  ').expect(201)).body.title).toBe('Hive')
    })

    it('tells every active admin once, then puts the approved game on the proposer’s shelf', async () => {
        const proposalId = await propose('Azul', 'shelf')

        expect((await notificationsFor('game_proposal_submitted', proposalId)).map(entry => entry.accountId)).toEqual([1, 3])

        const approved = await request(app.getHttpServer()).post(`/admin/proposals/${proposalId}/approve`).set(asAdmin).send({})

        expect(approved.status).toBeLessThan(300)
        const createdGameId = Number(approved.body.createdGameId)
        const shelf = await database.execute({ sql: 'SELECT 1 FROM OwnedGame WHERE accountId = 2 AND gameId = ?', args: [createdGameId] })
        const [approval] = await notificationsFor('game_proposal_approved', proposalId)

        expect(shelf.rows).toHaveLength(1)
        expect(approval).toEqual({ accountId: 2, data: expect.objectContaining({ createdGameId }) })
    })

    it('puts an approved game on the wishlist when asked, and adds nothing when not asked', async () => {
        const wishlistProposal = await propose('Cascadia', 'wishlist')
        const plainProposal = await propose('Patchwork')

        const wishlisted = await request(app.getHttpServer()).post(`/admin/proposals/${wishlistProposal}/approve`).set(asAdmin).send({})
        const plain = await request(app.getHttpServer()).post(`/admin/proposals/${plainProposal}/approve`).set(asAdmin).send({})

        const wishlist = await database.execute({
            sql: 'SELECT 1 FROM WishlistedGame WHERE accountId = 2 AND gameId = ?',
            args: [Number(wishlisted.body.createdGameId)],
        })
        const untouched = await database.execute({
            sql: 'SELECT (SELECT COUNT(*) FROM OwnedGame WHERE gameId = ?) + (SELECT COUNT(*) FROM WishlistedGame WHERE gameId = ?)',
            args: [Number(plain.body.createdGameId), Number(plain.body.createdGameId)],
        })

        expect(wishlist.rows).toHaveLength(1)
        expect(Number(untouched.rows[0]?.[0])).toBe(0)
    })

    it('adds nothing for a rejected proposal, and for a duplicate only the existing game it asked for', async () => {
        const rejected = await propose('Rejected game', 'shelf')
        const duplicate = await propose('Duplicate game', 'wishlist')
        const before = await database.execute('SELECT (SELECT COUNT(*) FROM OwnedGame) + (SELECT COUNT(*) FROM WishlistedGame)')

        await request(app.getHttpServer())
            .post(`/admin/proposals/${rejected}/reject`)
            .set(asAdmin)
            .send({ reviewNotes: 'Not a board game' })
        const existing = await database.execute(
            "INSERT INTO Game (imageUrl, gameAvgDuration, minPlayers, maxPlayers) VALUES ('', 30, 2, 4) RETURNING id",
        )

        await request(app.getHttpServer())
            .post(`/admin/proposals/${duplicate}/duplicate`)
            .set(asAdmin)
            .send({ duplicateOfGameId: Number(existing.rows[0]?.id), reviewNotes: 'Already listed' })
            .expect(201)

        const after = await database.execute('SELECT (SELECT COUNT(*) FROM OwnedGame) + (SELECT COUNT(*) FROM WishlistedGame)')
        const statuses = await database.execute({
            sql: 'SELECT status FROM GameProposal WHERE id IN (?, ?) ORDER BY id',
            args: [rejected, duplicate],
        })

        expect(statuses.rows.map(row => row.status)).toEqual(['rejected', 'duplicate'])
        // The duplicate's wishlist entry moved to the existing game (#385); the rejection added nothing.
        expect(Number(after.rows[0]?.[0])).toBe(Number(before.rows[0]?.[0]) + 1)
        const moved = await database.execute({
            sql: 'SELECT 1 FROM WishlistedGame WHERE accountId = 2 AND gameId = ?',
            args: [Number(existing.rows[0]?.id)],
        })

        expect(moved.rows).toHaveLength(1)
    })

    describe('reviewing a proposal', () => {
        async function proposeBare(title: string, extra: Record<string, unknown> = {}): Promise<number> {
            const response = await request(app.getHttpServer())
                .post('/profile/users/2/proposals')
                .set(asProposer)
                .send({ title, ...extra })
                .expect(201)

            return Number(response.body.id)
        }

        async function createTag(name: string): Promise<number> {
            const category = await database.execute({
                sql: 'INSERT INTO TagCategory (name) VALUES (?) RETURNING id',
                args: [`${name} category`],
            })
            const tag = await database.execute({
                sql: 'INSERT INTO Tag (name, categoryId) VALUES (?, ?) RETURNING id',
                args: [name, Number(category.rows[0]?.id)],
            })

            return Number(tag.rows[0]?.id)
        }

        it('will not approve without players and length, and invents none', async () => {
            const proposalId = await proposeBare('Hanabi')

            const refused = await request(app.getHttpServer())
                .post(`/admin/proposals/${proposalId}/approve`)
                .set(asAdmin)
                .send({})
                .expect(400)

            expect(refused.body.message).toBe('The proposal has no gameAvgDuration, minPlayers, maxPlayers; set them to approve it.')
            const status = await database.execute({ sql: 'SELECT status FROM GameProposal WHERE id = ?', args: [proposalId] })

            expect(status.rows[0]?.status).toBe('pending')
        })

        it('creates the game with exactly the reviewed values, both titles, the chosen tags and its own copy of the artwork', async () => {
            const proposalId = await proposeBare('Codenames', { proposedTags: 'party' })
            const partyTag = await createTag('Party')

            const approved = await request(app.getHttpServer())
                .post(`/admin/proposals/${proposalId}/approve`)
                .set(asAdmin)
                .send({
                    minPlayers: 2,
                    maxPlayers: 8,
                    gameAvgDuration: 15,
                    imageUrl: 'https://example.test/codenames.png',
                    retailPrice: 24.95,
                    editions: [
                        { languageCode: 'en', title: 'Codenames', isPrimary: true },
                        { languageCode: 'es', title: 'Código Secreto', isPrimary: false },
                    ],
                    tagIds: [partyTag],
                })
                .expect(201)
            const gameId = Number(approved.body.createdGameId)

            const game = await database.execute({
                sql: 'SELECT imageUrl, gameAvgDuration, minPlayers, maxPlayers, retailPriceCents FROM Game WHERE id = ?',
                args: [gameId],
            })
            const editions = await database.execute({
                sql: 'SELECT languageCode, title, isPrimary FROM GameEdition WHERE gameId = ? ORDER BY languageCode',
                args: [gameId],
            })
            const tags = await database.execute({ sql: 'SELECT tagId FROM GameTag WHERE gameId = ?', args: [gameId] })
            const artwork = await database.execute({
                sql: 'SELECT hash, contentType, sourceUrl FROM GameArtwork WHERE gameId = ?',
                args: [gameId],
            })

            expect(artwork.rows[0]).toEqual(
                expect.objectContaining({ contentType: 'image/webp', sourceUrl: 'https://example.test/codenames.png' }),
            )
            expect({ ...game.rows[0] }).toEqual({
                imageUrl: `/artwork/${gameId}-${String(artwork.rows[0]?.hash)}.webp`,
                gameAvgDuration: 15,
                minPlayers: 2,
                maxPlayers: 8,
                retailPriceCents: 2495,
            })
            expect(editions.rows.map(row => [row.languageCode, row.title, Number(row.isPrimary)])).toEqual([
                ['en', 'Codenames', 1],
                ['es', 'Código Secreto', 0],
            ])
            expect(tags.rows.map(row => Number(row.tagId))).toEqual([partyTag])
        })

        it('records the title language, defaulting to the request language, and approves into editions with it primary', async () => {
            const german = await request(app.getHttpServer())
                .post('/profile/users/2/proposals')
                .set(asProposer)
                .send({
                    title: 'Die Siedler von Catan',
                    titleLanguage: 'DE',
                    otherTitles: [{ languageCode: 'en', title: ' Catan ' }],
                })
                .expect(201)

            expect(german.body).toEqual(
                expect.objectContaining({ titleLanguage: 'de', otherTitles: [{ languageCode: 'en', title: 'Catan' }] }),
            )

            const spanish = await request(app.getHttpServer())
                .post('/profile/users/2/proposals')
                .set(asProposer)
                .set('Accept-Language', 'es-ES,es;q=0.9')
                .send({ title: 'Ciudadelas' })
                .expect(201)

            expect(spanish.body).toEqual(expect.objectContaining({ titleLanguage: 'es', otherTitles: [] }))

            // A proposal from before the column existed reads as English.
            const old = await database.execute("INSERT INTO GameProposal (submittedBy, title) VALUES (2, 'Old proposal') RETURNING id")
            const listed = await request(app.getHttpServer())
                .get(`/admin/proposals/${Number(old.rows[0]?.id)}`)
                .set(asAdmin)
                .expect(200)

            expect(listed.body).toEqual(expect.objectContaining({ titleLanguage: 'en', otherTitles: [] }))

            // Approving without editions creates the proposal's own, with its title's language primary.
            const approved = await request(app.getHttpServer())
                .post(`/admin/proposals/${german.body.id}/approve`)
                .set(asAdmin)
                .send({ minPlayers: 3, maxPlayers: 4, gameAvgDuration: 90 })
                .expect(201)
            const editions = await database.execute({
                sql: 'SELECT languageCode, title, isPrimary FROM GameEdition WHERE gameId = ? ORDER BY languageCode',
                args: [Number(approved.body.createdGameId)],
            })

            expect(editions.rows.map(row => [row.languageCode, row.title, Number(row.isPrimary)])).toEqual([
                ['de', 'Die Siedler von Catan', 1],
                ['en', 'Catan', 0],
            ])
        })

        it('refuses bad title languages and other titles on a proposal', async () => {
            for (const body of [
                { titleLanguage: 'deutsch' },
                { titleLanguage: 'de', otherTitles: [{ languageCode: 'DE', title: 'Catan' }] },
                {
                    otherTitles: [
                        { languageCode: 'en', title: 'A' },
                        { languageCode: 'en', title: 'B' },
                    ],
                },
                { otherTitles: [{ languageCode: 'xx-yy-zz', title: 'A' }] },
                { otherTitles: [{ languageCode: 'en', title: '   ' }] },
            ]) {
                await request(app.getHttpServer())
                    .post('/profile/users/2/proposals')
                    .set(asProposer)
                    .send({ title: 'Catan', ...body })
                    .expect(400)
            }
        })

        it('approves nothing while the artwork address is a dead link, and says why', async () => {
            const proposalId = await proposeBare('Hanamikoji', { imageUrl: 'https://example.test/missing.png' })

            const refused = await request(app.getHttpServer())
                .post(`/admin/proposals/${proposalId}/approve`)
                .set(asAdmin)
                .send({ minPlayers: 2, maxPlayers: 2, gameAvgDuration: 15 })
                .expect(400)
            const status = await database.execute({ sql: 'SELECT status FROM GameProposal WHERE id = ?', args: [proposalId] })

            expect(refused.body.message).toBe('Artwork: example.test answered 404.')
            expect(status.rows[0]?.status).toBe('pending')

            // Clearing the address approves it without artwork.
            await request(app.getHttpServer())
                .post(`/admin/proposals/${proposalId}/approve`)
                .set(asAdmin)
                .send({ minPlayers: 2, maxPlayers: 2, gameAvgDuration: 15, imageUrl: '' })
                .expect(201)
        })

        it('refuses unknown tags and more minimum than maximum players', async () => {
            const proposalId = await proposeBare('Skull')
            const base = { minPlayers: 3, maxPlayers: 6, gameAvgDuration: 20 }

            await request(app.getHttpServer())
                .post(`/admin/proposals/${proposalId}/approve`)
                .set(asAdmin)
                .send({ ...base, tagIds: [999_999] })
                .expect(400)
            await request(app.getHttpServer())
                .post(`/admin/proposals/${proposalId}/approve`)
                .set(asAdmin)
                .send({ ...base, minPlayers: 7 })
                .expect(400)
        })

        it('tells the proposer the rejection reason the admin wrote', async () => {
            const proposalId = await proposeBare('Monopoly')

            await request(app.getHttpServer())
                .post(`/admin/proposals/${proposalId}/reject`)
                .set(asAdmin)
                .send({ reviewNotes: 'This is not a board game we track.' })
                .expect(201)

            const message = await database.execute({
                sql: "SELECT message FROM Notification WHERE type = 'game_proposal_rejected' AND json_extract(data, '$.proposalId') = ?",
                args: [proposalId],
            })

            expect(String(message.rows[0]?.message)).toContain('This is not a board game we track.')
        })

        it('points the proposer to the game a duplicate duplicates, and needs that game', async () => {
            const proposalId = await proposeBare('Los colonos de Catan')
            const catan = await database.execute(
                "INSERT INTO Game (imageUrl, gameAvgDuration, minPlayers, maxPlayers) VALUES ('', 90, 3, 4) RETURNING id",
            )
            const catanId = Number(catan.rows[0]?.id)

            await database.batch([
                {
                    sql: "INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary) VALUES (?, 'en', 'Catan', 'catan', 1)",
                    args: [catanId],
                },
            ])

            await request(app.getHttpServer()).post(`/admin/proposals/${proposalId}/duplicate`).set(asAdmin).send({}).expect(400)
            await request(app.getHttpServer())
                .post(`/admin/proposals/${proposalId}/duplicate`)
                .set(asAdmin)
                .send({ duplicateOfGameId: 999_999 })
                .expect(404)
            await request(app.getHttpServer())
                .post(`/admin/proposals/${proposalId}/duplicate`)
                .set(asAdmin)
                .send({ duplicateOfGameId: catanId, reviewNotes: 'Listed under its English title.' })
                .expect(201)

            const [notification] = await notificationsFor('game_proposal_duplicate', proposalId)

            expect(notification).toEqual({
                accountId: 2,
                data: {
                    gameTitle: 'Los colonos de Catan',
                    proposalId,
                    duplicateOfGameId: catanId,
                    duplicateOfTitle: 'Catan',
                    reviewNotes: 'Listed under its English title.',
                },
            })
        })

        it('counts proposals per status and lists the pending queue oldest first', async () => {
            const response = await request(app.getHttpServer())
                .get('/admin/proposals')
                .query({ status: 'pending', limit: 100 })
                .set(asAdmin)
                .expect(200)
            const submitted = response.body.proposals.map((proposal: { submittedAt: string; id: number }) => [
                proposal.submittedAt,
                proposal.id,
            ])

            expect(response.body.statusCounts).toEqual(
                expect.objectContaining({
                    pending: response.body.pagination.totalItems,
                    rejected: expect.any(Number),
                    duplicate: expect.any(Number),
                }),
            )
            expect(submitted).toEqual([...submitted].sort((a, b) => String(a[0]).localeCompare(String(b[0])) || a[1] - b[1]))
        })
    })

    // #345: a game the catalogue has, under any edition's title, is offered instead of proposed again.
    it('refuses a proposal for a game the catalogue has, under any of its titles, and names the game', async () => {
        const azul = Number((await database.execute("SELECT gameId FROM GameEdition WHERE normalizedTitle = 'azul'")).rows[0]?.[0])

        await database.execute({
            sql: "INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary) VALUES (?, 'es', 'Azul: Edición española', ?, 0)",
            args: [azul, 'azul-edicion-espanola'],
        })
        const send = (title: string) =>
            request(app.getHttpServer()).post('/profile/users/2/proposals').set(asProposer).send({ title, addTo: 'shelf' })

        for (const title of ['azul', '  AZUL ', 'Azul: edicion espanola']) {
            const refused = await send(title).expect(409)

            expect(refused.body).toEqual(
                expect.objectContaining({
                    statusCode: 409,
                    code: 'GAME_ALREADY_IN_CATALOGUE',
                    context: { gameId: azul, gameTitle: 'Azul' },
                }),
            )
        }

        const before = Number((await database.execute('SELECT COUNT(*) FROM GameProposal WHERE submittedBy = 2')).rows[0]?.[0])

        // A title that only contains a catalogue title is a different game.
        await send('Azul: Summer Pavilion').expect(201)
        expect(Number((await database.execute('SELECT COUNT(*) FROM GameProposal WHERE submittedBy = 2')).rows[0]?.[0])).toBe(before + 1)
    })

    // #385: a proposed game is on the proposer's shelf or wishlist at once, as the pending proposal itself.
    describe('a proposed game waiting for review', () => {
        const asMember = { Authorization: `Bearer ${sessionFor('user_member')}` }

        async function newGame(title: string): Promise<number> {
            const game = await database.execute(
                "INSERT INTO Game (imageUrl, gameAvgDuration, minPlayers, maxPlayers) VALUES ('', 45, 2, 5) RETURNING id",
            )
            const gameId = Number(game.rows[0]?.id)

            await database.execute({
                sql: "INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary) VALUES (?, 'en', ?, ?, 1)",
                args: [gameId, title, title.toLowerCase().replaceAll(' ', '-')],
            })
            return gameId
        }

        it('is the proposer’s pending proposal, and nowhere in the catalogue for anyone', async () => {
            const proposalId = await propose('Glorious Pending Quest', 'shelf')

            const mine = await request(app.getHttpServer()).get('/profile/users/2/proposals').set(asProposer).expect(200)

            expect(mine.body).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ id: proposalId, status: 'pending', addTo: 'shelf', title: 'Glorious Pending Quest' }),
                ]),
            )
            // No game exists for it: Browse and search list nothing, for the proposer or anyone else.
            for (const [userId, headers] of [
                [2, asProposer],
                [4, asMember],
            ] as const) {
                const browse = await request(app.getHttpServer())
                    .get(`/collection/users/${userId}/browse/games`)
                    .query({ search: 'Glorious Pending' })
                    .set(headers)
                    .expect(200)

                expect(JSON.stringify(browse.body)).not.toContain('Glorious Pending Quest')
            }
            const games = await database.execute("SELECT COUNT(*) FROM GameEdition WHERE title = 'Glorious Pending Quest'")

            expect(Number(games.rows[0]?.[0])).toBe(0)
            // Other people can't read the proposer's proposals.
            await request(app.getHttpServer()).get('/profile/users/2/proposals').set(asMember).expect(403)
        })

        it('moves to the existing game on the shelf when it is a duplicate, off the wishlist, and says so', async () => {
            const existingId = await newGame('Shelf Twin')

            await database.execute({ sql: 'INSERT INTO WishlistedGame (accountId, gameId) VALUES (2, ?)', args: [existingId] })
            const proposalId = await propose('Shelf Twin Deluxe', 'shelf')

            await request(app.getHttpServer())
                .post(`/admin/proposals/${proposalId}/duplicate`)
                .set(asAdmin)
                .send({ duplicateOfGameId: existingId })
                .expect(201)

            const owned = await database.execute({ sql: 'SELECT 1 FROM OwnedGame WHERE accountId = 2 AND gameId = ?', args: [existingId] })
            const wished = await database.execute({
                sql: 'SELECT 1 FROM WishlistedGame WHERE accountId = 2 AND gameId = ?',
                args: [existingId],
            })
            const activity = await database.execute({
                sql: 'SELECT actionType FROM CollectionActivity WHERE accountId = 2 AND gameId = ? ORDER BY id',
                args: [existingId],
            })
            const message = await database.execute({
                sql: "SELECT message FROM Notification WHERE type = 'game_proposal_duplicate' AND json_extract(data, '$.proposalId') = ?",
                args: [proposalId],
            })
            const [notification] = await notificationsFor('game_proposal_duplicate', proposalId)

            expect(owned.rows).toHaveLength(1)
            expect(wished.rows).toHaveLength(0)
            expect(activity.rows.map(row => row.actionType)).toEqual(['added', 'unwishlisted'])
            expect(notification?.data).toEqual(expect.objectContaining({ duplicateOfGameId: existingId, placedOn: 'shelf' }))
            expect(String(message.rows[0]?.message)).toContain('It is on your shelf now.')
        })

        it('keeps a duplicate already on the shelf as it is, and wishes for nothing the proposer owns', async () => {
            const ownedId = await newGame('Owned Twin')

            await database.execute({ sql: 'INSERT INTO OwnedGame (accountId, gameId) VALUES (2, ?)', args: [ownedId] })
            // An old, inconsistent wishlist row for a game already owned: the shelf duplicate clears it.
            await database.execute({ sql: 'INSERT INTO WishlistedGame (accountId, gameId) VALUES (2, ?)', args: [ownedId] })
            const onShelf = await propose('Owned Twin Again', 'shelf')
            const onWishlist = await propose('Owned Twin Wished', 'wishlist')

            for (const proposalId of [onShelf, onWishlist]) {
                await request(app.getHttpServer())
                    .post(`/admin/proposals/${proposalId}/duplicate`)
                    .set(asAdmin)
                    .send({ duplicateOfGameId: ownedId })
                    .expect(201)
            }

            const rows = await database.execute({
                sql: 'SELECT (SELECT COUNT(*) FROM OwnedGame WHERE gameId = ?), (SELECT COUNT(*) FROM WishlistedGame WHERE gameId = ?)',
                args: [ownedId, ownedId],
            })
            const [shelfNotice] = await notificationsFor('game_proposal_duplicate', onShelf)
            const [wishNotice] = await notificationsFor('game_proposal_duplicate', onWishlist)

            expect([Number(rows.rows[0]?.[0]), Number(rows.rows[0]?.[1])]).toEqual([1, 0])
            expect(shelfNotice?.data['placedOn']).toBe('shelf')
            expect(wishNotice?.data).not.toHaveProperty('placedOn')
            // A proposal already reviewed is not reviewed again: no second notification, nothing moves.
            await request(app.getHttpServer())
                .post(`/admin/proposals/${onShelf}/duplicate`)
                .set(asAdmin)
                .send({ duplicateOfGameId: ownedId })
                .expect(404)
            expect(await notificationsFor('game_proposal_duplicate', onShelf)).toHaveLength(1)
        })

        it('leaves the shelf when rejected, and the notification says where it was', async () => {
            const proposalId = await propose('Rejected Shelf Game', 'shelf')

            await request(app.getHttpServer())
                .post(`/admin/proposals/${proposalId}/reject`)
                .set(asAdmin)
                .send({ reviewNotes: 'Not a board game' })
                .expect(201)

            const mine = await request(app.getHttpServer()).get('/profile/users/2/proposals').set(asProposer).expect(200)
            const [notification] = await notificationsFor('game_proposal_rejected', proposalId)

            expect(mine.body.find((proposal: { id: number }) => proposal.id === proposalId)).toEqual(
                expect.objectContaining({ status: 'rejected' }),
            )
            expect(notification?.data).toEqual(expect.objectContaining({ reviewNotes: 'Not a board game', addTo: 'shelf' }))
            const message = await database.execute({
                sql: "SELECT message FROM Notification WHERE type = 'game_proposal_rejected' AND json_extract(data, '$.proposalId') = ?",
                args: [proposalId],
            })

            // The reason gets its full stop before the sentence that follows it.
            expect(String(message.rows[0]?.message)).toBe(
                'Your game proposal "Rejected Shelf Game" was rejected: Not a board game. It is no longer on your shelf.',
            )
        })

        it('allows 20 waiting at once per account, and one more once one is reviewed', async () => {
            const send = (title: string) =>
                request(app.getHttpServer()).post('/profile/users/4/proposals').set(asMember).send({ title, addTo: 'shelf' })
            const ids: Array<number> = []

            for (let index = 1; index <= 20; index++) ids.push(Number((await send(`Member game ${index}`).expect(201)).body.id))

            const refused = await send('Member game 21').expect(409)
            const pending = await database.execute("SELECT COUNT(*) FROM GameProposal WHERE submittedBy = 4 AND status = 'pending'")

            expect(refused.body).toEqual(
                expect.objectContaining({ statusCode: 409, code: 'TOO_MANY_PENDING_PROPOSALS', context: { pendingLimit: 20 } }),
            )
            expect(Number(pending.rows[0]?.[0])).toBe(20)

            await request(app.getHttpServer())
                .post(`/admin/proposals/${ids[0]}/reject`)
                .set(asAdmin)
                .send({ reviewNotes: 'No.' })
                .expect(201)
            await send('Member game 21').expect(201)
        })

        it('takes titles by the rules for names', async () => {
            const send = (body: Record<string, unknown>) =>
                request(app.getHttpServer()).post('/profile/users/2/proposals').set(asProposer).send(body)

            await send({ title: '████████' }).expect(400)
            await send({ title: 'Quiet​game' }).expect(400)
            await send({ title: 'Plain title', otherTitles: [{ languageCode: 'de', title: '━━━━━━' }] }).expect(400)
            await send({ title: 'Ticket to Ride: Europe – 15th Anniversary™ 🚂' }).expect(201)
        })
    })
})
