#!/usr/bin/env node

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const repositoryRoot = resolve(join(fileURLToPath(new URL('.', import.meta.url)), '../..'))
const temporaryDirectory = await mkdtemp(join(tmpdir(), 'board-vault-db-'))
const databasePath = join(temporaryDirectory, 'empty-state.db')
const schemaPath = resolve(repositoryRoot, 'database/schema/schema.sql')
const schema = await readFile(schemaPath, 'utf8')

const run = (command, args, env = {}, input = '') => new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
        cwd: repositoryRoot,
        env: { ...process.env, ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('close', code => resolvePromise({ code, stdout, stderr }))
    child.stdin.end(input)
})

try {
    const sqlite = await run('sqlite3', [databasePath], {}, `${schema}\nPRAGMA integrity_check;\n`)
    if (sqlite.code !== 0) {
        throw new Error(`sqlite3 failed. Install sqlite3 to run empty-state verification.\n${sqlite.stderr}`)
    }
    if (sqlite.stdout.trim() !== 'ok') {
        throw new Error(`Schema integrity check failed: ${sqlite.stdout.trim()}`)
    }

    const migration = await run('node', [resolve(repositoryRoot, 'database/scripts/migrate.mjs')], {
        TURSO_DATABASE_URL: `file:${databasePath}`,
        MIGRATION_BASELINE: '0005',
        TURSO_AUTH_TOKEN: '',
    })
    if (migration.code !== 0) {
        throw new Error(`Migration baseline verification failed.\n${migration.stderr}`)
    }

    const structure = await run(
        'sqlite3',
        [databasePath],
        {},
        `
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'GroupGameInterest')
                THEN 'group-interest: ok' ELSE 'group-interest: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'GroupAcquisitionDecision')
                THEN 'group-decision: ok' ELSE 'group-decision: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'GroupPerson')
                THEN 'group-person: ok' ELSE 'group-person: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'GroupPersonGameOwnership')
                THEN 'group-person-ownership: ok' ELSE 'group-person-ownership: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'GroupPersonGamePreference')
                THEN 'group-person-preference: ok' ELSE 'group-person-preference: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM pragma_table_info('Meet') WHERE name = 'notes')
                THEN 'meet-notes: ok' ELSE 'meet-notes: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'MeetGameVote')
                THEN 'meet-game-vote: ok' ELSE 'meet-game-vote: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM pragma_table_info('MeetGame') WHERE name = 'broughtByAccountId')
                AND EXISTS (SELECT 1 FROM pragma_table_info('MeetGame') WHERE name = 'broughtByPersonId')
                THEN 'meet-game-bringer: ok' ELSE 'meet-game-bringer: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'GroupActivity')
                AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'group_activity_no_update')
                AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'group_activity_no_delete')
                THEN 'group-activity: ok' ELSE 'group-activity: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'UsageEvent')
                AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'UsageDaily')
                AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'UsageOptOut')
                AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'UsageNotice')
                THEN 'usage-analytics: ok' ELSE 'usage-analytics: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM pragma_table_info('Account') WHERE name = 'locale')
                THEN 'account-locale: ok' ELSE 'account-locale: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'TagTranslation')
                AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'TagCategoryTranslation')
                THEN 'tag-translations: ok' ELSE 'tag-translations: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'GameEdition')
                AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'GameEdition_one_primary')
                THEN 'game-editions: ok' ELSE 'game-editions: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'IdempotencyKey')
                AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'IdempotencyKey_createdAt')
                THEN 'idempotency-keys: ok' ELSE 'idempotency-keys: missing' END;
            SELECT CASE WHEN (SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name IN (
                    'Notification_account_created', 'GroupMembership_group', 'Meet_group_status_date', 'GameTag_tag',
                    'GameReview_game', 'UserGroup_createdBy', 'Invitation_toAccount', 'MeetGame_broughtByAccount')) = 8
                THEN 'hot-query-indexes: ok' ELSE 'hot-query-indexes: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'GroupPersonTakeover')
                AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'GroupPersonTakeover_createdAt')
                THEN 'group-person-takeover: ok' ELSE 'group-person-takeover: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ProblemReport')
                AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'ProblemReport_lastSeenAt')
                THEN 'problem-report: ok' ELSE 'problem-report: missing' END;
            SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'GameTranslation')
                THEN 'game-translation-dropped: ok' ELSE 'game-translation-dropped: present' END;
            SELECT CASE WHEN (SELECT COUNT(*) FROM SchemaMigrations) = 38
                AND (SELECT MAX(version) FROM SchemaMigrations) = '0038'
                THEN 'migration-state: ok' ELSE 'migration-state: invalid' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM pragma_table_info('GroupPerson') WHERE name = 'claimEmail')
                THEN 'group-person-claim-email: ok' ELSE 'group-person-claim-email: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM pragma_table_info('GroupPerson') WHERE name = 'claimExpiresAt')
                THEN 'group-person-claim-expiry: ok' ELSE 'group-person-claim-expiry: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'MeetPersonAttendee')
                THEN 'meet-person-attendee: ok' ELSE 'meet-person-attendee: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'MeetPersonGame')
                THEN 'meet-person-game: ok' ELSE 'meet-person-game: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'RecommendationFeedbackParticipant')
                THEN 'participant-feedback: ok' ELSE 'participant-feedback: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM pragma_table_info('Invitation') WHERE name = 'expiresAt')
                THEN 'invitation-expiry: ok' ELSE 'invitation-expiry: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM pragma_table_info('Invitation') WHERE name = 'groupPersonId')
                THEN 'invitation-group-person: ok' ELSE 'invitation-group-person: missing' END;
            SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM pragma_table_info('Account') WHERE name IN ('password', 'email_verified', 'verification_token', 'verification_token_expires_at', 'password_reset_token', 'password_reset_token_expires_at'))
                THEN 'legacy-credentials-dropped: ok' ELSE 'legacy-credentials-dropped: present' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'MeetGameResult')
                THEN 'game-results: ok' ELSE 'game-results: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM pragma_table_info('GameProposal') WHERE name = 'addTo')
                THEN 'proposal-add-to: ok' ELSE 'proposal-add-to: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'GameArtwork')
                THEN 'game-artwork: ok' ELSE 'game-artwork: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM pragma_table_info('Game') WHERE name = 'retailPriceCents')
                THEN 'game-retail-price: ok' ELSE 'game-retail-price: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM pragma_table_info('Game') WHERE name = 'wikidataId')
                AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'Game_wikidataId')
                THEN 'game-wikidata-id: ok' ELSE 'game-wikidata-id: missing' END;
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'MeetGameNotOwned')
                THEN 'meet-game-not-owned: ok' ELSE 'meet-game-not-owned: missing' END;
        `,
    )
    if (structure.code !== 0 || !structure.stdout.includes('group-interest: ok') || !structure.stdout.includes('group-decision: ok') || !structure.stdout.includes('group-person: ok') || !structure.stdout.includes('group-person-ownership: ok') || !structure.stdout.includes('group-person-preference: ok') || !structure.stdout.includes('meet-notes: ok') || !structure.stdout.includes('migration-state: ok') || !structure.stdout.includes('meet-person-attendee: ok') || !structure.stdout.includes('meet-person-game: ok') || !structure.stdout.includes('participant-feedback: ok') || !structure.stdout.includes('group-person-claim-email: ok') || !structure.stdout.includes('group-person-claim-expiry: ok') || !structure.stdout.includes('invitation-expiry: ok') || !structure.stdout.includes('invitation-group-person: ok') || !structure.stdout.includes('legacy-credentials-dropped: ok') || !structure.stdout.includes('game-results: ok') || !structure.stdout.includes('proposal-add-to: ok') || !structure.stdout.includes('game-artwork: ok') || !structure.stdout.includes('game-retail-price: ok') || !structure.stdout.includes('meet-game-vote: ok') || !structure.stdout.includes('meet-game-bringer: ok') || !structure.stdout.includes('group-activity: ok') || !structure.stdout.includes('usage-analytics: ok') || !structure.stdout.includes('account-locale: ok') || !structure.stdout.includes('tag-translations: ok') || !structure.stdout.includes('game-editions: ok') || !structure.stdout.includes('idempotency-keys: ok') || !structure.stdout.includes('hot-query-indexes: ok') || !structure.stdout.includes('group-person-takeover: ok') || !structure.stdout.includes('problem-report: ok') || !structure.stdout.includes('game-translation-dropped: ok') || !structure.stdout.includes('game-wikidata-id: ok') || !structure.stdout.includes('meet-game-not-owned: ok')) {
        throw new Error(`Migrated schema assertions failed.\n${structure.stdout}\n${structure.stderr}`)
    }

    console.log(`Empty-state schema integrity: ${sqlite.stdout.trim()}`)
    process.stdout.write(migration.stdout)
} finally {
    await rm(temporaryDirectory, { recursive: true, force: true })
}
