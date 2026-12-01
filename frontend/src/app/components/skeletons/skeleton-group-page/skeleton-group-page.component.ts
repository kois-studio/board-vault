import { Component } from '@angular/core'
import { SkeletonLibraryComponent } from '../skeleton-library/skeleton-library.component'
import { SkeletonRecentSessionsComponent } from '../skeleton-recent-sessions/skeleton-recent-sessions.component'
import { SkeletonStandingsComponent } from '../skeleton-standings/skeleton-standings.component'

/**
 * The group page while your groups load (#260), in the layout of #390 (#394): the next game night in one line, the
 * group's pulse band, the section links, recent game nights as History cards, the standings (they hold their place
 * while they load) and the library, in the grid and sizes of `group-view.component.html`.
 */
@Component({
    imports: [SkeletonRecentSessionsComponent, SkeletonStandingsComponent, SkeletonLibraryComponent],
    selector: 'app-skeleton-group-page',
    host: { class: 'block motion-safe:animate-pulse', 'aria-hidden': 'true', 'data-testid': 'group-page-skeleton' },
    template: `
        <div class="flex flex-col space-y-8 py-6">
            <div class="space-y-3">
                <!-- The next game night: icon, a short line and the link, as when none is planned. -->
                <div class="flex min-h-14 items-center gap-3 rounded-2xl border border-bv-border bg-bv-surface px-4 py-3 shadow-sm" data-testid="next-night-skeleton">
                    <div class="flex h-6 min-w-0 flex-1 items-center gap-2">
                        <div class="h-[18px] w-[18px] shrink-0 rounded bg-bv-border"></div>
                        <div class="h-3.5 w-40 max-w-full rounded bg-bv-border"></div>
                        <div class="h-3.5 w-16 shrink-0 rounded bg-bv-border"></div>
                    </div>
                </div>

                <!-- The pulse band: three numbers, then who brings what (one column on phones). -->
                <div class="rounded-2xl border border-bv-border bg-bv-surface p-4 shadow-sm sm:p-5" data-testid="pulse-skeleton">
                    <div class="flex flex-col gap-4 lg:flex-row lg:items-center lg:gap-8">
                        <div class="flex shrink-0 gap-6">
                            @for (count of counts; track count) {
                                <div data-testid="pulse-count-skeleton">
                                    <div class="flex h-[30px] items-center"><div class="h-6 w-8 rounded bg-bv-border"></div></div>
                                    <div class="flex h-4 items-center"><div class="h-3 w-12 rounded bg-bv-border"></div></div>
                                </div>
                            }
                        </div>
                        <!-- As the band's own skeleton while the collection loads: the worth line shows only when copies have a price. -->
                        <div class="min-w-0 flex-1 lg:border-l lg:border-bv-border lg:pl-8">
                            <div class="flex h-4 items-center"><div class="h-3 w-24 rounded bg-bv-border"></div></div>
                            <div class="mt-2 flex gap-2">
                                @for (face of faces; track face) {
                                    <div class="h-7 w-7 rounded-full bg-bv-surface-2"></div>
                                }
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <div class="rounded-2xl border border-bv-border bg-bv-surface p-2 shadow-sm">
                <div class="flex gap-2 overflow-hidden">
                    @for (link of links; track link) {
                        <div class="h-9 w-20 shrink-0 rounded-xl bg-bv-surface-2"></div>
                    }
                </div>
            </div>

            <div>
                <div class="mt-1 flex h-8 items-center"><div class="h-6 w-48 rounded bg-bv-border"></div></div>
                <div class="mt-1 flex h-6 items-center"><div class="h-4 w-64 max-w-full rounded bg-bv-border"></div></div>
                <app-skeleton-recent-sessions class="mt-5" [nested]="true" />
            </div>

            <app-skeleton-standings [nested]="true" />

            <div>
                <div class="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                    <div class="min-w-0">
                        <div class="mt-1 flex h-8 items-center"><div class="h-6 w-56 max-w-full rounded bg-bv-border"></div></div>
                        <div class="mt-1 flex h-6 items-center"><div class="h-4 w-72 max-w-full rounded bg-bv-border"></div></div>
                    </div>
                    <!-- The player count filter. -->
                    <div class="flex flex-wrap items-center gap-2">
                        <div class="h-3.5 w-12 rounded bg-bv-border"></div>
                        @for (count of playerCounts; track count) {
                            <div class="h-9 w-9 rounded-full bg-bv-surface-2"></div>
                        }
                    </div>
                </div>
                <app-skeleton-library class="mt-5" [nested]="true" />
            </div>
        </div>
    `,
})
export class SkeletonGroupPageComponent {
    protected readonly counts = [1, 2, 3]
    protected readonly faces = [1, 2, 3, 4]
    protected readonly links = [1, 2, 3, 4, 5, 6]
    /** As many as `GroupViewComponent.PLAYER_COUNTS`. */
    protected readonly playerCounts = [2, 3, 4, 5, 6]
}
