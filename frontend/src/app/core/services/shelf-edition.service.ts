import { Injectable, inject, signal } from '@angular/core'
import { firstValueFrom } from 'rxjs'
import { Api } from '../../api/api'
import type { GameEditionType } from '../../api/api.types'
import { preselectedEdition } from '../utils/editionChoice'

/** What the chooser asks: which language the copy is in, that is which of these editions it is. */
export type EditionQuestion = {
    /** The game's title as the page shows it. */
    gameTitle: string
    editions: ReadonlyArray<GameEditionType>
    /** The edition to start on; null for "Not sure". */
    selectedId: number | null
    answer: (answer: { editionId: number | null } | null) => void
}

/**
 * The one way a game goes onto the shelf (ADR-0025): a game with several editions asks which one the person
 * owns, preselecting the edition in the page's language, else the primary one; a game with one edition does not
 * ask. The question is shown by `<app-edition-choice-dialog>` in the app shell, in terms of languages (#412); the
 * game page changes an owned copy's edition with its own row of language chips.
 */
@Injectable({ providedIn: 'root' })
export class ShelfEditionService {
    private readonly api = inject(Api)

    /** The question being asked, if any. */
    public readonly question = signal<EditionQuestion | null>(null)

    /**
     * Adds the game to My Games, asking which edition first when it has several. Resolves with the edition the
     * person chose (null: not said, or not asked), or with null when they cancel and nothing was added; rejects when
     * the editions or the add fail. A page that already has the game's editions passes them instead of asking the
     * API again.
     */
    public async addToShelf(
        userId: number,
        game: { id: number },
        gameTitle: string,
        knownEditions?: ReadonlyArray<GameEditionType>,
    ): Promise<{ editionId: number | null } | null> {
        const editions = knownEditions ?? (await firstValueFrom(this.api.getGameEditions(game.id)))
        let editionId: number | null = null

        if (editions.length > 1) {
            const answer = await this.ask({
                gameTitle,
                editions,
                selectedId: preselectedEdition(editions)?.id ?? null,
            })

            if (!answer) return null
            editionId = answer.editionId
        }

        await firstValueFrom(this.api.addGameToUserCollection(userId, game.id, editionId))
        return { editionId }
    }

    private ask(question: Omit<EditionQuestion, 'answer'>): Promise<{ editionId: number | null } | null> {
        return new Promise((resolve) => {
            this.question.set({
                ...question,
                answer: (answer) => {
                    this.question.set(null)
                    resolve(answer)
                },
            })
        })
    }
}
