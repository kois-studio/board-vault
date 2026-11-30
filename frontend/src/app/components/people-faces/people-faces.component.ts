import { Component, computed, input } from '@angular/core'
import type { PublicUserType } from '../../api/api.types'
import { formatList } from '../../core/i18n/format'
import { initialsAvatar } from '../../core/utils/initialsAvatar'
import { ImageProfileComponent } from '../image-profile/image-profile.component'
import { IconComponent } from '../ui/icon/icon.component'

/** One face in a row: someone with or without an account. */
export type PersonFace = {
    key: string
    name: string
    avatar: PublicUserType['avatar'] | null | undefined
    /** Muted: they left the group or deleted their account (ADR-0018). */
    muted?: boolean
    /** Marked with an award: they won (#390). */
    highlight?: boolean
}

/**
 * A row of overlapping faces, the way the app shows "who" at a glance: who came, who played,
 * who won (#390). Shows `max` faces and "+N" for the rest. The faces are decoration; screen
 * readers get `label`, or the names when no label is given.
 */
@Component({
    selector: 'app-people-faces',
    imports: [ImageProfileComponent, IconComponent],
    templateUrl: './people-faces.component.html',
})
export class PeopleFacesComponent {
    readonly people = input.required<Array<PersonFace>>()
    readonly max = input(5)
    readonly size = input<'small' | 'base'>('small')
    /** What screen readers read instead of the faces, such as "Played by Ana and Leo. Ana won." */
    readonly label = input<string | null>(null)

    protected readonly shown = computed(() => this.people().slice(0, this.max()))
    protected readonly hidden = computed(() => Math.max(0, this.people().length - this.max()))
    protected readonly readable = computed(() => this.label() ?? formatList(this.people().map((person) => person.name)))

    protected avatarOf(person: PersonFace): PublicUserType['avatar'] {
        return person.avatar ?? initialsAvatar(person.name)
    }

    protected moreLabel(count: number): string {
        return $localize`:After a row of faces, how many more people there are; read only as a hint, the names are read separately:+${count}:count:`
    }
}
