import { Component, computed, input } from '@angular/core'
import { RouterLink } from '@angular/router'
import type { GroupStanding, UserType } from '../../api/api.types'
import { PeopleFacesComponent, type PersonFace } from '../people-faces/people-faces.component'
import { IconComponent } from '../ui/icon/icon.component'
import { TitleTileComponent } from '../ui/title-tile/title-tile.component'

export type HistoryEntryView = {
    id: string
    /** The group's name; empty on the group's own page, where the date is the title. */
    title: string
    /** "2 October 2026": a past night's time says nothing (recorded nights default to noon). */
    dateLabel: string
    weekday: string
    day: string
    /** Router link to the session; null renders no Open link. */
    link: Array<string | number> | null
    /** `left` mutes the avatar: they are no longer in the group (ADR-0018). */
    attendees: Array<{ key: string; name: string; avatar: UserType['avatar'] | null; standing?: GroupStanding }>
    /** "With Ana, Leo and 3 more". */
    attendeeSummary: string
    notes: string | null
    /** The viewer neither came nor played: a night of their group's history they were not at (#373). */
    absent?: boolean
    games: Array<{
        /** The game's id: also picks its title tile's colour when it has no artwork (#387). */
        key: string
        title: string
        imageUrl: string | null
        link: Array<string | number> | null
        /** "Ana won", or empty when no winner was recorded. */
        winners: string
        playCount?: number
        /** "Ana and Leo", or null when players were not recorded. */
        playedBy: string | null
        /** Every attendee played. */
        everyonePlayed: boolean
        /** Who played it, as faces; winners are highlighted (#390). */
        players: Array<PersonFace>
    }>
}

/** One recorded game night: who came, what they played, who won. The history page and the landing example render it. */
@Component({
    selector: 'app-history-entry',
    imports: [RouterLink, IconComponent, PeopleFacesComponent, TitleTileComponent],
    templateUrl: './history-entry.component.html',
})
export class HistoryEntryComponent {
    readonly entry = input.required<HistoryEntryView>()

    /** Who came, as faces; the summary next to them names them. */
    protected readonly attendeeFaces = computed(
        (): Array<PersonFace> =>
            this.entry().attendees.map((person) => ({
                key: person.key,
                name: person.name,
                avatar: person.avatar,
                muted: person.standing === 'left' || person.standing === 'deleted',
            })),
    )

    /** The Open link's name for screen readers, with the night's date. */
    public openLabel(dateLabel: string): string {
        return $localize`:Accessible name of the Open link on a recorded game night; the placeholder is its date:Open the session of ${dateLabel}:date:`
    }

    /** The name of a game's cover link for screen readers. */
    public viewLabel(title: string): string {
        return $localize`:Accessible name of a game's cover link in a recorded game night; the placeholder is the game title:View ${title}:title:`
    }

    /** Who played a game, for its tooltip and screen readers. */
    public playedByLabel(names: string): string {
        return $localize`:Who played a game in a recorded night; the placeholder is a list of names:Played by ${names}:names:`
    }

    /** What screen readers hear for a game's faces: who played it, and who won. */
    public playersLabel(game: HistoryEntryView['games'][number]): string {
        const played = this.playedByLabel(game.playedBy ?? '')
        return game.winners ? `${played}. ${game.winners}.` : played
    }

    public hideBrokenImage(event: Event): void {
        const image = event.target
        if (image instanceof HTMLImageElement) image.hidden = true
    }
}
