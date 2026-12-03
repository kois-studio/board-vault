import type { MeetType } from '../../api/api.types'
import { formatDateTime, relativeDays } from '../i18n/format'

/** A planned night counts as over this long after it was to start. */
const SESSION_LENGTH_MS = 12 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
/**
 * A started night stays live this long after its date: through a long night that runs late (#96), but not for
 * weeks when nobody finished it.
 */
const LIVE_FOR_MS = DAY_MS

/**
 * Where a scheduled or active session stands: `planned` until it starts, `live` while it is running, and
 * `wrap-up` once the night is over but nobody has finished it with what was played: a planned night 12 hours
 * after its date, a started one a day after. Completed and cancelled sessions return null.
 */
export type UpcomingState = 'live' | 'planned' | 'wrap-up'

export function upcomingState(meet: Pick<MeetType, 'status' | 'meetDate'>, now = Date.now()): UpcomingState | null {
    if (meet.status !== 'scheduled' && meet.status !== 'active') return null
    const live = meet.status === 'active'
    if (new Date(meet.meetDate).getTime() + (live ? LIVE_FOR_MS : SESSION_LENGTH_MS) < now) return 'wrap-up'
    return live ? 'live' : 'planned'
}

export type SessionDateParts = { month: string; day: string; weekday: string; time: string; year: string }

/** Calendar parts in the session's own timezone, for date blocks. */
export function sessionDateParts(meet: Pick<MeetType, 'meetDate' | 'timezone'>): SessionDateParts {
    const date = new Date(meet.meetDate)
    const part = (options: Intl.DateTimeFormatOptions) => formatDateTime(date, options, meet.timezone)
    return {
        month: part({ month: 'short' }),
        day: part({ day: 'numeric' }),
        weekday: part({ weekday: 'short' }),
        time: part({ hour: '2-digit', minute: '2-digit', hour12: false }),
        year: part({ year: 'numeric' }),
    }
}

/** The session's date in its own timezone, as the options ask ("Sat 24 Oct", "24 Oct 2026"). */
export function sessionDate(meet: Pick<MeetType, 'meetDate' | 'timezone'>, options: Intl.DateTimeFormatOptions): string {
    return formatDateTime(new Date(meet.meetDate), options, meet.timezone)
}

/** Calendar days from today to the session: 0 today, 1 tomorrow, -1 yesterday. */
export function daysUntil(meetDate: string, now = new Date()): number {
    const startOfDay = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
    return Math.round((startOfDay(new Date(meetDate)) - startOfDay(now)) / DAY_MS)
}

/** "Today", "Tomorrow", "In 5 days", "Yesterday", "3 weeks ago", counted in calendar days. */
export function relativeDay(meetDate: string, now = new Date()): string {
    return relativeDays(daysUntil(meetDate, now))
}
