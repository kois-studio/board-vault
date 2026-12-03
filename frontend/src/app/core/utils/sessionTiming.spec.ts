import { upcomingState } from './sessionTiming'

describe('upcomingState', () => {
    const now = Date.parse('2026-12-03T12:00:00.000Z')
    const hoursAgo = (hours: number) => new Date(now - hours * 60 * 60 * 1000).toISOString()

    it('keeps a planned night planned until 12 hours after its date, then waits for results', () => {
        expect(upcomingState({ status: 'scheduled', meetDate: hoursAgo(-48) }, now)).toBe('planned')
        expect(upcomingState({ status: 'scheduled', meetDate: hoursAgo(11) }, now)).toBe('planned')
        expect(upcomingState({ status: 'scheduled', meetDate: hoursAgo(13) }, now)).toBe('wrap-up')
    })

    it('shows a started night as live for a day after its date, through a long night that runs late (#96)', () => {
        expect(upcomingState({ status: 'active', meetDate: hoursAgo(0) }, now)).toBe('live')
        expect(upcomingState({ status: 'active', meetDate: hoursAgo(13) }, now)).toBe('live')
        expect(upcomingState({ status: 'active', meetDate: hoursAgo(23) }, now)).toBe('live')
        // Started ahead of its planned time.
        expect(upcomingState({ status: 'active', meetDate: hoursAgo(-1) }, now)).toBe('live')
    })

    it('no longer shows a night started long ago and never finished as live: it waits for results', () => {
        expect(upcomingState({ status: 'active', meetDate: hoursAgo(25) }, now)).toBe('wrap-up')
        expect(upcomingState({ status: 'active', meetDate: hoursAgo(21 * 24) }, now)).toBe('wrap-up')
    })

    it('has no state for a finished or cancelled night, however old', () => {
        expect(upcomingState({ status: 'completed', meetDate: hoursAgo(1) }, now)).toBeNull()
        expect(upcomingState({ status: 'cancelled', meetDate: hoursAgo(-24) }, now)).toBeNull()
    })
})
