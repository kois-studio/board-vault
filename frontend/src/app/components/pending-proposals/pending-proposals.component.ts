import { Component, input } from '@angular/core'
import { RouterLink } from '@angular/router'
import type { GameProposalType } from '../../api/api.types'
import { CardGameComponent } from '../card-game/card-game.component'
import { IconComponent } from '../ui/icon/icon.component'

/**
 * The proposer's pending proposals with `addTo` this shelf or wishlist, newest first (#385).
 * The proposal itself is the entry until it is reviewed (ADR-0031): there is no game for it yet.
 */
export function pendingProposalsFor(proposals: ReadonlyArray<GameProposalType>, place: 'shelf' | 'wishlist'): Array<GameProposalType> {
    return proposals
        .filter((proposal) => proposal.status === 'pending' && proposal.addTo === place)
        .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt) || b.id - a.id)
}

/**
 * Proposed games waiting for review, on My Games or the Wishlist (#385). Each card has the proposed
 * title, a placeholder cover (an unreviewed image is not shown) and a "Waiting for review" chip, and
 * opens the proposals page. Nobody else sees them: they come from the proposer's own proposals.
 */
@Component({
    imports: [CardGameComponent, IconComponent, RouterLink],
    selector: 'app-pending-proposals',
    templateUrl: 'pending-proposals.component.html',
})
export class PendingProposalsComponent {
    readonly proposals = input.required<ReadonlyArray<GameProposalType>>()
    readonly place = input.required<'shelf' | 'wishlist'>()
}
