import { TestBed } from '@angular/core/testing'
import { provideRouter } from '@angular/router'
import type { GameCompleteType, HistoryRecordType, HistoryUserType } from '../../api/api.types'
import { toHistoryEntryView } from '../../core/utils/historyEntryView'
import { HistoryEntryComponent } from './history-entry.component'

describe('HistoryEntryComponent', () => {
    const ana: HistoryUserType = {
        id: 1,
        username: 'ana',
        displayName: 'Ana',
        avatar: { type: 'initials', initials: 'A', backgroundColor: '#4f46e5', iconName: null, emoji: null },
    }
    const game = (id: number, title: string) => ({ id, title, titleTranslations: {}, imageUrl: '' }) as unknown as GameCompleteType
    const played = (id: number, title: string) => ({ gameData: game(id, title), playedBy: [ana], playCount: 1 })

    it('lists a night’s games in the order they were played, whatever their catalogue ids (#379)', async () => {
        // As the API sends them: Cascadia first, then Brass, then Azul, while their ids run the other way.
        const record: HistoryRecordType = {
            meetData: {
                id: 5,
                groupId: 7,
                createdBy: 1,
                meetDate: '2026-11-03T12:00:00.000Z',
                isConfirmed: true,
                status: 'completed',
                timezone: 'Europe/Madrid',
                notes: null,
            },
            attendedBy: [ana],
            gamesPlayed: [played(150, 'Cascadia'), played(67, 'Brass'), played(60, 'Azul')],
        }
        await TestBed.configureTestingModule({ imports: [HistoryEntryComponent], providers: [provideRouter([])] }).compileComponents()
        const fixture = TestBed.createComponent(HistoryEntryComponent)
        fixture.componentRef.setInput('entry', toHistoryEntryView(record, { groupName: 'Thursday group', currentUserId: 1 }))
        fixture.detectChanges()

        const element = fixture.nativeElement as HTMLElement
        const rows = [...element.querySelectorAll('ol[data-testid="history-games"] > li')]
        expect(rows.map((row) => ['Azul', 'Brass', 'Cascadia'].find((title) => row.textContent?.includes(title)))).toEqual([
            'Cascadia',
            'Brass',
            'Azul',
        ])
    })
})
