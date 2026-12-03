import type { CanMatchFn, Route, UrlSegment } from '@angular/router'

/** An id as Board Vault gives them out, written in an address: a whole number from 1, with no sign, leading zero or anything after. */
export const isAddressId = (value: string): boolean => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))

/**
 * For a route with ids in its address (`games/:gameId`): it matches only when each of them is an id. Any other address,
 * such as `/games/abc`, matches no page and the 404 page shows, instead of a page waiting for a game that cannot be.
 */
export const idsInAddress: CanMatchFn = (route: Route, segments: Array<UrlSegment>) =>
    (route.path ?? '').split('/').every((part, index) => !part.startsWith(':') || isAddressId(segments[index]?.path ?? ''))
