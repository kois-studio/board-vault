import { Component } from '@angular/core'
import { SkeletonHistoryEntryComponent } from '../skeleton-history-entry/skeleton-history-entry.component'

/**
 * The History page while its first nights load (#260), in the grid and sizes of `history-page.component.html`: the four
 * numbers with the Game and Group filters, the most played game, then a month of nights as History cards
 * (`app-history-entry`, #390). The filters show only when there is something to choose, so it holds both, the most the
 * page shows. The page says "Loading history…" to screen readers next to it.
 */
@Component({
    imports: [SkeletonHistoryEntryComponent],
    selector: 'app-skeleton-history',
    host: { class: 'block motion-safe:animate-pulse', 'aria-hidden': 'true', 'data-testid': 'history-page-skeleton' },
    template: `
        <div class="mb-8 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between" data-testid="history-summary-skeleton">
            <div class="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:flex-1">
                @for (stat of stats; track stat) {
                    <div class="rounded-lg border border-bv-border bg-bv-surface px-4 py-3" data-testid="history-stat-skeleton">
                        <div class="flex h-4 items-center"><div class="h-3 w-16 max-w-full rounded bg-bv-border"></div></div>
                        <div class="flex h-8 items-center"><div class="h-6 w-10 rounded bg-bv-border"></div></div>
                    </div>
                }
            </div>
            <div class="flex flex-col gap-3 sm:flex-row lg:w-auto">
                @for (filter of filters; track filter) {
                    <div class="grid gap-1 sm:min-w-40 lg:w-64" data-testid="history-filter-skeleton">
                        <div class="flex h-5 items-center"><div class="h-3.5 w-12 rounded bg-bv-border"></div></div>
                        <div class="h-[39px] rounded-lg border border-bv-border bg-bv-surface"></div>
                    </div>
                }
            </div>
        </div>

        <!-- "Most played: …" -->
        <div class="-mt-4 mb-8 flex h-5 items-center"><div class="h-3.5 w-56 max-w-full rounded bg-bv-border"></div></div>

        <!-- A month: its name and how many nights, then the nights. -->
        <div class="mb-3 flex h-7 items-center gap-3">
            <div class="h-5 w-32 rounded bg-bv-border"></div>
            <div class="h-3.5 w-20 rounded bg-bv-border"></div>
        </div>
        <ul class="space-y-4">
            @for (card of cards; track card) {
                <li><app-skeleton-history-entry /></li>
            }
        </ul>
    `,
})
export class SkeletonHistoryComponent {
    protected readonly stats = [1, 2, 3, 4]
    protected readonly filters = [1, 2]
    protected readonly cards = [1, 2, 3]
}
