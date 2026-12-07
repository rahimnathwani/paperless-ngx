import { ComponentFixture, TestBed } from '@angular/core/testing'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { StoragePath } from 'src/app/data/storage-path'
import { buildFolderTree } from 'src/app/utils/folder-tree'
import { MoveToFolderDialogComponent } from './move-to-folder-dialog.component'

const tree = buildFolderTree([
  { id: 1, name: 'Egypt/Nile Bay/Assets/Title deeds' },
  { id: 2, name: 'Egypt/Nile Bay/Assets/Leases' },
  { id: 3, name: 'Oman/Saltwater/Assets/Title deeds' },
] as StoragePath[])

describe('MoveToFolderDialogComponent', () => {
  let component: MoveToFolderDialogComponent
  let fixture: ComponentFixture<MoveToFolderDialogComponent>

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [MoveToFolderDialogComponent],
      providers: [NgbActiveModal],
    })
    fixture = TestBed.createComponent(MoveToFolderDialogComponent)
    component = fixture.componentInstance
    component.root = tree
  })

  const labels = () =>
    Array.from(
      fixture.nativeElement.querySelectorAll('.tree-row') as NodeListOf<Element>
    ).map((row) => row.textContent.trim())

  it('opens at the current folder, with its parents expanded and siblings shown', () => {
    component.initialPath = 'Egypt/Nile Bay/Assets/Title deeds'
    fixture.detectChanges()
    expect(labels()).toEqual([
      'Egypt',
      'Nile Bay',
      'Assets',
      'Leases',
      'Title deeds',
      'Oman',
    ])
    expect(component.selected().path).toEqual(
      'Egypt/Nile Bay/Assets/Title deeds'
    )
  })

  it('expands a folder when its arrow is clicked', () => {
    component.initialPath = ''
    fixture.detectChanges()
    expect(labels()).toEqual(['Egypt', 'Oman'])
    fixture.nativeElement.querySelectorAll('.tree-toggle')[1].click()
    fixture.detectChanges()
    expect(labels()).toEqual(['Egypt', 'Oman', 'Saltwater'])
  })

  it('refuses a folder being moved and anything inside it', () => {
    component.disabledPaths = ['Egypt/Nile Bay']
    component.initialPath = 'Egypt/Nile Bay/Assets'
    fixture.detectChanges()
    expect(component.selected()).toBeNull()
    component.select(tree.children[1])
    expect(component.selected().path).toEqual('Oman')
    const confirmed = jest.fn()
    component.confirmed.subscribe(confirmed)
    component.confirm()
    expect(confirmed).toHaveBeenCalledWith(tree.children[1])
  })
})
