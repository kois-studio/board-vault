import { TestBed } from '@angular/core/testing'
import { CopyTextComponent } from './copy-text.component'

describe('CopyTextComponent', () => {
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')

    afterEach(() => {
        if (original) Object.defineProperty(navigator, 'clipboard', original)
        else Reflect.deleteProperty(navigator, 'clipboard')
    })

    function render(writeText: (text: string) => Promise<void>) {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
        const fixture = TestBed.createComponent(CopyTextComponent)
        fixture.componentRef.setInput('text', 'Friday group')
        fixture.detectChanges()
        const element = fixture.nativeElement as HTMLElement
        const click = async () => {
            element.querySelector('button')?.click()
            await fixture.whenStable()
            fixture.detectChanges()
        }
        return { fixture, element, click }
    }

    it('only writes on request and clears confirmation when the text changes', async () => {
        const writeText = vi.fn(async () => {})
        const { fixture, element, click } = render(writeText)
        expect(writeText).not.toHaveBeenCalled()
        await click()
        expect(writeText).toHaveBeenCalledWith('Friday group')
        expect(element.textContent).toContain('Copied')
        fixture.componentRef.setInput('text', 'Saturday group')
        fixture.detectChanges()
        expect(element.textContent).not.toContain('Copied')
    })

    it('shows selectable text when the browser denies clipboard access', async () => {
        const { element, click } = render(async () => {
            throw new Error('Permission denied')
        })
        await click()
        expect(element.querySelector('[role="status"]')?.textContent).toContain('Friday group')
        expect(element.textContent).not.toContain('Copied')
    })
})
