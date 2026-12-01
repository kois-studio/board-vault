import { Component, input } from '@angular/core'
import { SkeletonHistoryEntryComponent } from '../skeleton-history-entry/skeleton-history-entry.component'

/**
 * A group's recent game nights while they load (#260): the History cards of the group page (`app-history-entry`,
 * #390). It holds the most the page shows, three nights and the link to all of them (#394).
 */
@Component({
    imports: [SkeletonHistoryEntryComponent],
    selector: 'app-skeleton-recent-sessions',
    host: {
        class: 'block',
        '[class.motion-safe:animate-pulse]': '!nested()',
        'aria-hidden': 'true',
        'data-testid': 'recent-sessions-skeleton',
    },
    template: `
        <ul class="space-y-4">
            @for (card of cards; track card) {
                <li><app-skeleton-history-entry /></li>
            }
        </ul>
        <div class="mt-5 flex h-5 items-center"><div class="h-3.5 w-44 max-w-full rounded bg-bv-border"></div></div>
    `,
})
export class SkeletonRecentSessionsComponent {
    /** Inside another skeleton, which pulses for both. */
    readonly nested = input(false)
    protected readonly cards = [1, 2, 3]
}
