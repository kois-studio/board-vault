import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

import { createClient } from '@libsql/client'
import { INestApplication } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import request from 'supertest'

import { AppModule } from './../src/app.module.js'
import { ClerkTokenVerifier } from './../src/modules/common/auth/clerk-token-verifier.js'
import { FakeClerkTokenVerifier, sessionFor } from './fake-clerk-token-verifier.js'
import { removeTestDatabase } from './remove-test-database.js'

const repositoryRoot = resolve(__dirname, '../..')
const testDatabasePath = resolve(__dirname, 'browse-catalogue.e2e.sqlite')
const avatar = `'{"backgroundColor":"#2563EB","iconName":null,"emoji":"😎","type":"emoji","initials":""}'`

describe('browsing the catalogue with filters (e2e)', () => {
    let app: INestApplication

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
                VALUES (1, 'player@example.test', 'player', ${avatar}, 'Player', 'user_player', 0, 0);

                INSERT INTO Game (id, imageUrl, gameAvgDuration, minPlayers, maxPlayers) VALUES
                    (1, 'https://example.test/azul.jpg', 45, 2, 4),
                    (2, 'https://example.test/catan.jpg', 90, 3, 4),
                    (3, 'https://example.test/love-letter.jpg', 20, 2, 6),
                    (4, 'https://example.test/twilight.jpg', 240, 3, 6),
                    (5, 'https://example.test/codenames.jpg', 15, 2, 8);
                INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary) VALUES
                    (1, 'en', 'Azul', 'azul', 1), (1, 'es', 'Azul', 'azul', 0),
                    (2, 'en', 'Catan', 'catan', 1), (2, 'es', 'Los colonos de Catán', 'los-colonos-de-catan', 0),
                    (3, 'en', 'Love Letter', 'love-letter', 1), (3, 'es', 'Love Letter', 'love-letter', 0),
                    (4, 'en', 'Twilight Imperium', 'twilight-imperium', 1), (4, 'es', 'Twilight Imperium', 'twilight-imperium', 0),
                    (5, 'en', 'Codenames', 'codenames', 1), (5, 'es', 'Código Secreto', 'codigo-secreto', 0);

                INSERT INTO TagCategory (id, name) VALUES (1, 'Genre'), (2, 'Mechanic');
                INSERT INTO Tag (id, name, categoryId) VALUES (1, 'Abstract', 1), (2, 'Strategy', 1), (3, 'Trading', 2), (4, 'Unused', 2);
                INSERT INTO GameTag (gameId, tagId) VALUES (1, 1), (2, 2), (2, 3), (4, 2);
                -- Spanish for some: "Trading" and "Mechanic" have none, so they stay English.
                INSERT INTO TagTranslation (tagId, locale, name) VALUES (1, 'es', 'Abstracto'), (2, 'es', 'Estrategia'), (2, 'fr', 'Stratégie');
                INSERT INTO TagCategoryTranslation (categoryId, locale, name) VALUES (1, 'es', 'Género');

                INSERT INTO OwnedGame (accountId, gameId) VALUES (1, 2);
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
            .compile()

        app = moduleFixture.createNestApplication()
        await app.init()
    })

    afterAll(async () => {
        await app?.close()
        removeTestDatabase(testDatabasePath)
    })

    const asPlayer = { Authorization: `Bearer ${sessionFor('user_player')}` }

    async function browse(query: string): Promise<{ titles: Array<string>; totalItems: number; totalPages: number }> {
        const response = await request(app.getHttpServer()).get(`/collection/users/1/browse/games?${query}`).set(asPlayer).expect(200)

        return {
            titles: response.body.games.map((game: { titleTranslations: { en: string } }) => game.titleTranslations.en),
            totalItems: response.body.pagination.totalItems,
            totalPages: response.body.pagination.totalPages,
        }
    }

    it('lists the whole catalogue by title', async () => {
        expect(await browse('')).toEqual({
            titles: ['Azul', 'Catan', 'Codenames', 'Love Letter', 'Twilight Imperium'],
            totalItems: 5,
            totalPages: 1,
        })
    })

    it('sorts by the title in the reader’s language, else the English one', async () => {
        const response = await request(app.getHttpServer())
            .get('/collection/users/1/browse/games?sort=title')
            .set(asPlayer)
            .set('Accept-Language', 'es')
            .expect(200)

        // Codenames is Código Secreto and Catan is Los colonos de Catán in Spanish.
        expect(response.body.games.map((game: { titleTranslations: { en: string } }) => game.titleTranslations.en)).toEqual([
            'Azul',
            'Codenames',
            'Catan',
            'Love Letter',
            'Twilight Imperium',
        ])
    })

    it('pages through the filtered order', async () => {
        expect(await browse('limit=2&page=2')).toEqual({ titles: ['Codenames', 'Love Letter'], totalItems: 5, totalPages: 3 })
    })

    it('finds a game by any of its titles', async () => {
        expect((await browse('search=colonos')).titles).toEqual(['Catan'])
        expect((await browse('search=c%C3%B3digo')).titles).toEqual(['Codenames'])
    })

    it('shows and sorts a game whose only edition is not English, and finds it by that title', async () => {
        const database = createClient({ url: `file:${testDatabasePath}` })

        await database.batch([
            "INSERT INTO Game (id, imageUrl, gameAvgDuration, minPlayers, maxPlayers) VALUES (6, 'https://example.test/barenpark.jpg', 30, 2, 4)",
            "INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary) VALUES (6, 'de', 'Bärenpark', 'barenpark', 1)",
        ])

        try {
            const response = await request(app.getHttpServer()).get('/collection/users/1/browse/games').set(asPlayer).expect(200)
            const games = response.body.games as Array<{ titleTranslations: Record<string, string> }>

            expect(games.map(game => game.titleTranslations.de || game.titleTranslations.en)).toEqual([
                'Azul',
                'Bärenpark',
                'Catan',
                'Codenames',
                'Love Letter',
                'Twilight Imperium',
            ])
            expect(games[1]?.titleTranslations.de).toBe('Bärenpark')
            expect((await browse('search=barenpark')).totalItems).toBe(1)
            // A Spanish edition title finds the game for an English reader.
            expect((await browse('search=colonos')).titles).toEqual(['Catan'])
        } finally {
            await database.execute('DELETE FROM Game WHERE id = 6')
            database.close()
        }
    })

    it('keeps the games that play with the given number of people', async () => {
        expect((await browse('players=5')).titles).toEqual(['Codenames', 'Love Letter', 'Twilight Imperium'])
    })

    it('keeps a game without a maximum for any larger number of people', async () => {
        const database = createClient({ url: `file:${testDatabasePath}` })

        try {
            await database.execute('UPDATE Game SET maxPlayers = NULL WHERE id = 1')
            expect((await browse('players=5')).titles).toEqual(['Azul', 'Codenames', 'Love Letter', 'Twilight Imperium'])
            expect((await browse('players=1')).titles).toEqual([])
        } finally {
            await database.execute('UPDATE Game SET maxPlayers = 4 WHERE id = 1')
            database.close()
        }
    })

    it('splits games by average length without overlaps, leaving out games of unknown length', async () => {
        const database = createClient({ url: `file:${testDatabasePath}` })

        // An imported game (ADR-0030) whose playing time nobody knows: 0, or NULL.
        await database.execute(
            "INSERT INTO Game (id, imageUrl, gameAvgDuration, minPlayers, maxPlayers) VALUES (7, '', 0, 2, 4), (8, '', NULL, 2, 4)",
        )
        await database.execute(
            "INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary) VALUES (7, 'en', 'Dixit', 'dixit', 1), (8, 'en', 'Skull', 'skull', 1)",
        )
        try {
            expect((await browse('length=short')).titles).toEqual(['Codenames', 'Love Letter'])
            // Shortest first puts the unknown lengths last.
            expect((await browse('sort=shortest')).titles).toEqual([
                'Codenames',
                'Love Letter',
                'Azul',
                'Catan',
                'Twilight Imperium',
                'Dixit',
                'Skull',
            ])
            expect((await browse('length=medium')).titles).toEqual(['Azul'])
            expect((await browse('length=long')).titles).toEqual(['Catan'])
            expect((await browse('length=epic')).titles).toEqual(['Twilight Imperium'])
        } finally {
            await database.execute('DELETE FROM Game WHERE id IN (7, 8)')
            database.close()
        }
    })

    it('keeps the games that have every chosen tag', async () => {
        expect((await browse('tags=2')).titles).toEqual(['Catan', 'Twilight Imperium'])
        expect((await browse('tags=2,3')).titles).toEqual(['Catan'])
    })

    it('hides the games the user owns', async () => {
        expect(await browse('hideOwned=true')).toEqual({
            titles: ['Azul', 'Codenames', 'Love Letter', 'Twilight Imperium'],
            totalItems: 4,
            totalPages: 1,
        })
    })

    it('combines filters and sorts', async () => {
        expect((await browse('sort=shortest')).titles).toEqual(['Codenames', 'Love Letter', 'Azul', 'Catan', 'Twilight Imperium'])
        expect((await browse('sort=newest')).titles).toEqual(['Codenames', 'Twilight Imperium', 'Love Letter', 'Catan', 'Azul'])
        expect((await browse('players=3&tags=2&hideOwned=true')).titles).toEqual(['Twilight Imperium'])
    })

    it('rejects unknown filter values', async () => {
        for (const query of ['length=forever', 'tags=abc', 'players=0', 'sort=random']) {
            await request(app.getHttpServer()).get(`/collection/users/1/browse/games?${query}`).set(asPlayer).expect(400)
        }
    })

    it('lists only the tags some game has, with counts', async () => {
        const response = await request(app.getHttpServer()).get('/collection/tags').set(asPlayer).expect(200)

        expect(response.body).toEqual([
            { id: 1, name: 'Abstract', categoryName: 'Genre', gameCount: 1 },
            { id: 2, name: 'Strategy', categoryName: 'Genre', gameCount: 2 },
            { id: 3, name: 'Trading', categoryName: 'Mechanic', gameCount: 1 },
        ])
    })

    it('names tags in the reader’s language, falling back to English, sorted as that language sorts', async () => {
        const response = await request(app.getHttpServer()).get('/collection/tags').set(asPlayer).set('Accept-Language', 'es').expect(200)

        expect(response.body).toEqual([
            { id: 1, name: 'Abstracto', categoryName: 'Género', gameCount: 1 },
            { id: 2, name: 'Estrategia', categoryName: 'Género', gameCount: 2 },
            { id: 3, name: 'Trading', categoryName: 'Mechanic', gameCount: 1 },
        ])
    })

    it('shows a game’s tags in the reader’s language on its page', async () => {
        const tags = async (language: string) =>
            (
                await request(app.getHttpServer())
                    .get('/collection/users/1/games/2')
                    .set(asPlayer)
                    .set('Accept-Language', language)
                    .expect(200)
            ).body.tags

        expect(await tags('en')).toEqual([
            { tag: 'Strategy', category: 'Genre' },
            { tag: 'Trading', category: 'Mechanic' },
        ])
        expect(await tags('fr')).toEqual([
            { tag: 'Stratégie', category: 'Genre' },
            { tag: 'Trading', category: 'Mechanic' },
        ])
    })
})
