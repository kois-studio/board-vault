import { TestBed } from '@angular/core/testing'
import { of } from 'rxjs'
import { Api } from '../../../api/api'
import { ModalAddTagComponent } from './modal-add-tag.component'

describe('ModalAddTagComponent', () => {
    it('refuses a name of only spaces and takes the spaces around a name off', () => {
        const createAdminTag = vi.fn().mockReturnValue(of({ id: 1, name: 'Bluffing', categoryId: 2, translations: {} }))
        TestBed.configureTestingModule({
            imports: [ModalAddTagComponent],
            providers: [{ provide: Api, useValue: { createAdminTag } }],
        })
        const component = TestBed.createComponent(ModalAddTagComponent).componentInstance

        component.addTagForm.patchValue({ name: '   ', categoryId: 2 })
        component.onSubmit()
        expect(createAdminTag).not.toHaveBeenCalled()

        component.addTagForm.patchValue({ name: '  Bluffing ' })
        component.onSubmit()
        expect(createAdminTag).toHaveBeenCalledWith(expect.objectContaining({ name: 'Bluffing', categoryId: 2 }))
    })
})
