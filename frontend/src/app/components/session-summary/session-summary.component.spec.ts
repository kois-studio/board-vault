import { TestBed } from '@angular/core/testing'
import type { MeetType } from '../../api/api.types'
import { SessionSummaryComponent } from './session-summary.component'

describe('SessionSummaryComponent', () => {
    const render = (status: MeetType['status'], awaitingResults: boolean) => {
        const fixture = TestBed.createComponent(SessionSummaryComponent)
        fixture.componentRef.setInput('status', status)
        fixture.componentRef.setInput('date', { month: 'Nov', day: '11', weekday: 'Wed', time: '19:00', year: '2026' })
        fixture.componentRef.setInput('groupName', 'Fridays')
        fixture.componentRef.setInput('timezone', 'Europe/Madrid')
        fixture.componentRef.setInput('awaitingResults', awaitingResults)
        fixture.detectChanges()
        return (fixture.nativeElement as HTMLElement).textContent ?? ''
    }

    it('calls a night going on now live', () => {
        expect(render('active', false)).toContain('Live now')
    })

    it('says a night that is over waits for results, whether it was started or not', () => {
        for (const status of ['scheduled', 'active'] as const) {
            const text = render(status, true)
            expect(text).toContain('Waiting for results')
            expect(text).not.toContain('Live now')
        }
    })

    it('keeps a finished night finished', () => {
        expect(render('completed', true)).toContain('Completed')
    })
})
