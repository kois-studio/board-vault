import { HttpErrorResponse } from '@angular/common/http'

/**
 * Whether Board Vault answered that what was asked for is not there for you: a 404, such as a game that does not
 * exist or a game night of a group you are not in. Asking again will not change that, so a page says so and shows a
 * way on, not "Check your connection" and Retry.
 */
export function isNotFound(error: unknown): boolean {
    return error instanceof HttpErrorResponse && error.status === 404
}
