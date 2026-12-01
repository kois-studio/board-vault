import type { RateLimitOptions } from './rate-limit.guard.js'

export const HOUR = 3600
export const DAY = 86_400

/**
 * The per-account budgets of the routes that create rows, notify other people, or cost more than one read (#384).
 * Each is generous: a real game night never reaches it, a script soon does. Routes that share a `bucket` spend one
 * budget. docs/api.md ("Rate limits") lists which route uses which, and why the others have none.
 */
export const RATE_LIMITS = {
    /** `POST /groups` and the older `POST /dashboard/users/:userId/groups/create/:groupName`. */
    createGroup: { limit: 30, windowSeconds: DAY, bucket: 'groups:create' },
    /** A person added by name to a group (no account): each call is a new row. */
    addGroupPerson: { limit: 300, windowSeconds: DAY, bucket: 'group-people:create' },
    /** Editing, claiming or joining as a group person, and their games and wishes: these tell the group. */
    editGroupPeople: { limit: 300, windowSeconds: HOUR, bucket: 'group-people:edit' },
    /** Joining, leaving and removing members: each one tells the rest of the group. */
    changeMembership: { limit: 60, windowSeconds: HOUR, bucket: 'memberships:change' },
    /** The group's acquisition board: interest in a game, and the owner's decision. */
    acquisitionBoard: { limit: 300, windowSeconds: HOUR, bucket: 'groups:acquisition-board' },
    /** `POST /sessions`, `/sessions/live` and `/sessions/scheduled`: each makes a night, and live or planned ones tell the group. */
    createSession: { limit: 100, windowSeconds: DAY, bucket: 'sessions:create' },
    /** Every change to an existing night: people, games, votes, results, status. */
    editSession: { limit: 300, windowSeconds: HOUR, bucket: 'sessions:edit' },
    /** A game's rating and review (one per game, rewritten each time). */
    review: { limit: 300, windowSeconds: HOUR, bucket: 'reviews:write' },
    /** Suggestions score the group's whole library; the page asks again as choices change. */
    recommendations: { limit: 600, windowSeconds: HOUR, bucket: 'play:recommendations' },
    /** Each answer to a suggestion is a new row. */
    recommendationFeedback: { limit: 300, windowSeconds: HOUR, bucket: 'play:feedback' },
    /** Browse reads the whole catalogue for each page of results. */
    browseCatalogue: { limit: 600, windowSeconds: HOUR, bucket: 'catalogue:browse' },
} as const satisfies Record<string, RateLimitOptions>

/**
 * The safety net under every signed-in write, budget or not: an account that writes more than this is turned away
 * whatever the route (`WriteCeilingGuard`). A busy night is a few hundred writes.
 */
export const WRITE_CEILINGS = [
    { limit: 1000, windowSeconds: HOUR },
    { limit: 5000, windowSeconds: DAY },
] as const
