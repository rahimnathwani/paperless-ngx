import { DatePipe } from '@angular/common'
import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http'
import { provideHttpClientTesting } from '@angular/common/http/testing'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import {
  ActivatedRoute,
  ParamMap,
  Router,
  convertToParamMap,
} from '@angular/router'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { BehaviorSubject, Subject, of, throwError } from 'rxjs'
import { Document } from 'src/app/data/document'
import { StoragePath } from 'src/app/data/storage-path'
import { FolderService, UNFILED_PATH } from 'src/app/services/folder.service'
import { PermissionsService } from 'src/app/services/permissions.service'
import { DocumentTypeService } from 'src/app/services/rest/document-type.service'
import { DocumentService } from 'src/app/services/rest/document.service'
import { ToastService } from 'src/app/services/toast.service'
import { UploadDocumentsService } from 'src/app/services/upload-documents.service'
import { WebsocketStatusService } from 'src/app/services/websocket-status.service'
import { buildFolderTree } from 'src/app/utils/folder-tree'
import { FolderBrowserComponent } from './folder-browser.component'
import { MoveToFolderDialogComponent } from './move-to-folder-dialog/move-to-folder-dialog.component'

const storagePaths: StoragePath[] = [
  { id: 1, name: 'Egypt/Nile Bay/Assets/Title deeds', document_count: 3 },
  { id: 2, name: 'Egypt/Nile Bay/Assets/Leases', document_count: 0 },
  { id: 3, name: 'Egypt/Nile Bay/Articles', document_count: 1 },
  { id: 4, name: 'Egypt/Red Sea', document_count: 0 },
]

const deeds: Document[] = [
  {
    id: 11,
    title: 'Title deed - Plot 9',
    storage_path: 1,
    created: '2020-01-01',
    tags: [],
    mime_type: 'application/pdf',
    page_count: 1,
  },
  {
    id: 12,
    title: 'Title deed - Plot 10',
    storage_path: 1,
    created: '2019-01-01',
    tags: [],
    mime_type: 'application/pdf',
    page_count: 3,
  },
  {
    id: 13,
    title: 'Title deed - Plot 2',
    storage_path: 1,
    created: '2021-01-01',
    tags: [],
    mime_type: 'image/png',
    page_count: 2,
  },
]

describe('FolderBrowserComponent', () => {
  let fixture: ComponentFixture<FolderBrowserComponent>
  let component: FolderBrowserComponent
  let folderService: FolderService
  let documentService: DocumentService
  let router: Router
  let modalService: NgbModal
  let toastService: ToastService
  let uploadDocumentsService: UploadDocumentsService
  let params: BehaviorSubject<ParamMap>
  let listDocuments: jest.SpyInstance

  const open = (path: string) => {
    params.next(
      convertToParamMap(path === UNFILED_PATH ? { unfiled: 1 } : { path })
    )
    fixture.detectChanges()
  }

  const click = (key: string, init: MouseEventInit = {}) =>
    component.onRowClick(
      component.rows().find((r) => r.key === key),
      new MouseEvent('click', init)
    )

  const key = (k: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key: k, ...init })
    component.onKeyDown(event)
    return event
  }

  beforeEach(async () => {
    params = new BehaviorSubject(convertToParamMap({ path: '' }))
    await TestBed.configureTestingModule({
      imports: [FolderBrowserComponent],
      providers: [
        DatePipe,
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
        { provide: ActivatedRoute, useValue: { queryParamMap: params } },
        { provide: Router, useValue: { navigate: jest.fn() } },
      ],
    }).compileComponents()

    jest
      .spyOn(TestBed.inject(PermissionsService), 'currentUserCan')
      .mockReturnValue(true)
    jest
      .spyOn(TestBed.inject(DocumentTypeService), 'listAll')
      .mockReturnValue(
        of({ count: 1, all: [5], results: [{ id: 5, name: 'Title deed' }] })
      )
    folderService = TestBed.inject(FolderService)
    jest.spyOn(folderService, 'reload').mockImplementation(() => {
      const tree = buildFolderTree(storagePaths)
      folderService.tree.set(tree)
      return of(tree)
    })
    listDocuments = jest
      .spyOn(folderService, 'listDocuments')
      .mockImplementation((params) =>
        of(
          params['storage_path__id'] === 1 ||
            params['storage_path__id__in'] === '1'
            ? deeds.map((d) => ({ ...d }))
            : []
        )
      )
    documentService = TestBed.inject(DocumentService)
    jest
      .spyOn(documentService, 'list')
      .mockReturnValue(of({ count: 2, all: [], results: [] }))
    router = TestBed.inject(Router)
    modalService = TestBed.inject(NgbModal)
    toastService = TestBed.inject(ToastService)
    uploadDocumentsService = TestBed.inject(UploadDocumentsService)

    fixture = TestBed.createComponent(FolderBrowserComponent)
    component = fixture.componentInstance
    fixture.detectChanges()
  })

  afterEach(() => {
    component.ngOnDestroy()
    modalService.dismissAll()
  })

  it('shows the top-level folders and the unfiled folder at the root', () => {
    expect(component.rows().map((r) => r.name)).toEqual(['Egypt', 'Unfiled'])
    expect(component.unfiledCount()).toEqual(2)
    expect(fixture.nativeElement.textContent).toContain('Egypt')
    expect(uploadDocumentsService.uploadTarget()).toBeNull()
  })

  it('lists subfolders first, then files sorted by name', () => {
    open('Egypt/Nile Bay/Assets/Title deeds')
    expect(component.rows().map((r) => r.name)).toEqual([
      'Title deed - Plot 2',
      'Title deed - Plot 9',
      'Title deed - Plot 10',
    ])
    open('Egypt/Nile Bay')
    expect(component.rows().map((r) => r.name)).toEqual(['Articles', 'Assets'])
    expect(component.ancestry().map((n) => n.name)).toEqual([
      'Egypt',
      'Nile Bay',
    ])
    expect(component.title()).toEqual('Nile Bay')
    // the open folder and its parents are expanded in the tree
    expect(component.isExpanded(folderService.find('Egypt'))).toBe(true)
    expect(component.isExpanded(folderService.find('Egypt/Nile Bay'))).toBe(
      true
    )
  })

  it('sorts by column and reverses on a second click', () => {
    open('Egypt/Nile Bay/Assets/Title deeds')
    component.sortBy('created')
    expect(component.rows().map((r) => r.key)).toEqual(['d:12', 'd:11', 'd:13'])
    component.sortBy('created')
    expect(component.rows().map((r) => r.key)).toEqual(['d:13', 'd:11', 'd:12'])
    component.sortBy('pages')
    expect(component.rows().map((r) => r.key)).toEqual(['d:11', 'd:13', 'd:12'])
    component.sortBy('document_type')
    expect(component.rows().length).toEqual(3)
  })

  it('makes uploads go into the open folder', () => {
    open('Egypt/Nile Bay/Assets/Title deeds')
    fixture.detectChanges()
    expect(uploadDocumentsService.uploadTarget().label).toEqual('Title deeds')
    open(UNFILED_PATH)
    fixture.detectChanges()
    expect(uploadDocumentsService.uploadTarget()).toBeNull()
    expect(component.title()).toEqual('Unfiled')
  })

  it('selects with click, ctrl-click and shift-click', () => {
    open('Egypt/Nile Bay/Assets/Title deeds')
    click('d:13')
    expect([...component.selection()]).toEqual(['d:13'])
    click('d:12', { shiftKey: true })
    expect(component.selection().size).toEqual(3)
    click('d:11', { ctrlKey: true })
    expect([...component.selection()].sort()).toEqual(['d:12', 'd:13'])
    click('d:11')
    expect(component.statusText()).toEqual('3 items, 1 selected')
    key('ArrowDown')
    expect([...component.selection()]).toEqual(['d:12'])
    key('ArrowUp', { shiftKey: true })
    expect(component.selection().size).toEqual(2)
    key('a', { ctrlKey: true })
    expect(component.selection().size).toEqual(3)
    key('Escape')
    expect(component.selection().size).toEqual(0)
  })

  it('opens folders and documents, and goes up', () => {
    open('Egypt/Nile Bay')
    click('f:egypt/nile bay/assets')
    key('Enter')
    expect(router.navigate).toHaveBeenCalledWith(['folders'], {
      queryParams: { path: 'Egypt/Nile Bay/Assets' },
      replaceUrl: false,
    })
    open('Egypt/Nile Bay/Assets/Title deeds')
    component.openRow(component.rows()[0])
    expect(router.navigate).toHaveBeenCalledWith(['documents', 13])
    key('Backspace')
    expect(router.navigate).toHaveBeenCalledWith(['folders'], {
      queryParams: { path: 'Egypt/Nile Bay/Assets' },
      replaceUrl: false,
    })
  })

  it('returns to the last folder when opened without a path', () => {
    open('Egypt/Nile Bay')
    params.next(convertToParamMap({}))
    expect(router.navigate).toHaveBeenCalledWith(['folders'], {
      queryParams: { path: 'Egypt/Nile Bay' },
      replaceUrl: true,
    })
  })

  it('creates a new folder with a free name and starts renaming it', () => {
    open('Egypt/Nile Bay/Assets')
    const create = jest
      .spyOn(folderService, 'createFolder')
      .mockImplementation((parent, name) => {
        storagePaths.push({ id: 9, name: `${parent.path}/${name}` })
        return of(`${parent.path}/${name}`)
      })
    component.newFolder()
    expect(create.mock.calls[0][0].path).toEqual('Egypt/Nile Bay/Assets')
    expect(create.mock.calls[0][1]).toEqual('New folder')
    expect(component.renamingKey()).toEqual(
      'f:egypt/nile bay/assets/new folder'
    )
    expect(component.renameValue()).toEqual('New folder')
    component.cancelRename()
    component.newFolder()
    expect(create).toHaveBeenLastCalledWith(expect.anything(), 'New folder (2)')
    storagePaths.splice(4)
  })

  it('renames a folder and keeps the name box open on errors', () => {
    open('Egypt/Nile Bay')
    const rename = jest
      .spyOn(folderService, 'renameFolder')
      .mockReturnValueOnce(
        throwError(
          () => new Error('There is already a folder named "Assets" here.')
        )
      )
      .mockReturnValueOnce(of('Egypt/Nile Bay/Docs'))
    click('f:egypt/nile bay/articles')
    key('F2')
    expect(component.renamingKey()).toEqual('f:egypt/nile bay/articles')
    component.renameValue.set('assets')
    component.commitRename()
    expect(component.renameError()).toContain('already a folder')
    expect(component.renamingKey()).toEqual('f:egypt/nile bay/articles')
    component.renameValue.set('Docs')
    component.commitRename()
    expect(rename).toHaveBeenLastCalledWith(
      folderService.find('Egypt/Nile Bay/Articles'),
      'Docs'
    )
    expect(component.renamingKey()).toBeNull()
  })

  it('renames a document by changing its title', () => {
    open('Egypt/Nile Bay/Assets/Title deeds')
    const patch = jest
      .spyOn(documentService, 'patch')
      .mockReturnValue(of({} as Document))
    click('d:11')
    key('F2')
    component.renameValue.set('Title deed - Plot 9 (corrected)')
    const event = new KeyboardEvent('keydown', { key: 'Enter' })
    component.onRenameKeyDown(event)
    expect(patch).toHaveBeenCalledWith({
      id: 11,
      title: 'Title deed - Plot 9 (corrected)',
    })
  })

  it('moves documents with cut and paste', () => {
    open('Egypt/Nile Bay/Assets/Title deeds')
    const move = jest
      .spyOn(folderService, 'moveDocuments')
      .mockReturnValue(of(undefined))
    const info = jest.spyOn(toastService, 'showInfo')
    click('d:11')
    key('x', { ctrlKey: true })
    expect(
      component.isCut(component.rows().find((r) => r.key === 'd:11'))
    ).toBe(true)
    expect(component.canPaste()).toBe(true)
    open('Egypt/Nile Bay/Assets/Leases')
    key('v', { ctrlKey: true })
    expect(move).toHaveBeenCalledWith(
      [11],
      folderService.find('Egypt/Nile Bay/Assets/Leases')
    )
    expect(info).toHaveBeenCalledWith('Moved 1 item to "Leases".')
    expect(component.canPaste()).toBe(false)
  })

  it('keeps a selection made while a move is still running', () => {
    open('Egypt/Nile Bay/Assets/Title deeds')
    const done = new Subject<void>()
    jest.spyOn(folderService, 'moveDocuments').mockReturnValue(done)
    click('d:11')
    key('x', { ctrlKey: true })
    open('Egypt/Nile Bay/Assets/Leases')
    key('v', { ctrlKey: true })
    open('Egypt/Nile Bay/Assets/Title deeds')
    click('d:12')
    click('d:13', { ctrlKey: true })
    done.next()
    done.complete()
    expect([...component.selection()].sort()).toEqual(['d:12', 'd:13'])
  })

  it('selects the document given by "Show in folder"', () => {
    params.next(
      convertToParamMap({
        path: 'Egypt/Nile Bay/Assets/Title deeds',
        select: '12',
      })
    )
    fixture.detectChanges()
    expect([...component.selection()]).toEqual(['d:12'])
  })

  it('counts only visible items in the status bar', () => {
    open('Egypt/Nile Bay/Assets/Title deeds')
    component.selection.set(new Set(['d:11', 'd:999']))
    expect(component.statusText()).toEqual('3 items, 1 selected')
  })

  it('swaps the document type and pages columns for the folder while searching', () => {
    open('Egypt/Nile Bay/Assets/Title deeds')
    fixture.detectChanges()
    const headers = () =>
      Array.from(
        fixture.nativeElement.querySelectorAll(
          'thead th'
        ) as NodeListOf<Element>
      ).map((th) => th.textContent.trim())
    expect(headers()).toEqual([
      'Name',
      'Date',
      'Document type',
      'Pages',
      'Tags',
    ])
    component.activeSearch.set('deed')
    fixture.detectChanges()
    expect(headers()).toEqual(['Name', 'Folder', 'Date', 'Tags'])
  })

  it('moves by drag and drop and refuses drops into a folder itself', () => {
    open('Egypt/Nile Bay')
    const moveFolder = jest
      .spyOn(folderService, 'moveFolder')
      .mockReturnValue(of('x'))
    const assets = component
      .rows()
      .find((r) => r.key === 'f:egypt/nile bay/assets')
    const dataTransfer = {
      setData: jest.fn(),
      setDragImage: jest.fn(),
      effectAllowed: '',
      dropEffect: '',
    }
    const dragEvent = (type: string) => {
      const event = new Event(type) as any
      event.dataTransfer = dataTransfer
      event.preventDefault = jest.fn()
      event.stopPropagation = jest.fn()
      return event
    }
    component.onDragStart(assets, dragEvent('dragstart'))
    // into itself or a subfolder: not a drop target
    const self = dragEvent('dragover')
    component.onDragOver(
      folderService.find('Egypt/Nile Bay/Assets/Leases'),
      self
    )
    expect(self.preventDefault).not.toHaveBeenCalled()
    // into Red Sea: allowed
    const over = dragEvent('dragover')
    const redSea = folderService.find('Egypt/Red Sea')
    component.onDragOver(redSea, over)
    expect(over.preventDefault).toHaveBeenCalled()
    expect(component.isDropTarget(redSea)).toBe(true)
    component.onDrop(redSea, dragEvent('drop'))
    expect(moveFolder).toHaveBeenCalledWith(
      folderService.find('Egypt/Nile Bay/Assets'),
      redSea
    )
    expect(component.isDropTarget(redSea)).toBe(false)
  })

  it('documents cannot be dropped on the root, but can go to unfiled', () => {
    open('Egypt/Nile Bay/Assets/Title deeds')
    const move = jest
      .spyOn(folderService, 'moveDocuments')
      .mockReturnValue(of(undefined))
    const row = component.rows()[0]
    const dataTransfer = { setData: jest.fn(), setDragImage: jest.fn() }
    component.onDragStart(row, { dataTransfer } as any)
    const over = {
      dataTransfer: {},
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    } as any
    component.onDragOver(folderService.tree(), over)
    expect(over.preventDefault).not.toHaveBeenCalled()
    component.onDrop(component.unfiledNode(), over)
    expect(move).toHaveBeenCalledWith([13], component.unfiledNode())
  })

  it('opens the move dialog and moves to the chosen folder', () => {
    open('Egypt/Nile Bay/Assets/Title deeds')
    const move = jest
      .spyOn(folderService, 'moveDocuments')
      .mockReturnValue(of(undefined))
    click('d:11')
    click('d:12', { ctrlKey: true })
    let dialog: MoveToFolderDialogComponent
    const openModal = modalService.open.bind(modalService)
    jest.spyOn(modalService, 'open').mockImplementation((content, options) => {
      const ref = openModal(content, options)
      dialog = ref.componentInstance
      return ref
    })
    component.openMoveDialog()
    expect(dialog.itemCount).toEqual(2)
    expect(dialog.selected().path).toEqual('Egypt/Nile Bay/Assets/Title deeds')
    dialog.select(folderService.find('Egypt/Red Sea'))
    dialog.confirm()
    expect(move).toHaveBeenCalledWith(
      [11, 12],
      folderService.find('Egypt/Red Sea')
    )
  })

  it('refuses to delete a folder that has files, deletes empty ones', () => {
    open('Egypt/Nile Bay/Assets')
    let dialog
    const openModal = modalService.open.bind(modalService)
    jest.spyOn(modalService, 'open').mockImplementation((content, options) => {
      const ref = openModal(content, options)
      dialog = ref.componentInstance
      return ref
    })
    const deleteFolder = jest
      .spyOn(folderService, 'deleteFolder')
      .mockReturnValue(of(undefined))
    click('f:egypt/nile bay/assets/title deeds')
    key('Delete')
    expect(dialog.title).toEqual("Folder isn't empty")
    dialog.confirmClicked.emit()
    expect(deleteFolder).not.toHaveBeenCalled()

    click('f:egypt/nile bay/assets/leases')
    component.deleteSelection()
    expect(dialog.title).toEqual('Delete item')
    dialog.confirmClicked.emit()
    expect(deleteFolder).toHaveBeenCalledWith(
      folderService.find('Egypt/Nile Bay/Assets/Leases')
    )
  })

  it('moves deleted documents to the trash', () => {
    open('Egypt/Nile Bay/Assets/Title deeds')
    let dialog
    const openModal = modalService.open.bind(modalService)
    jest.spyOn(modalService, 'open').mockImplementation((content, options) => {
      const ref = openModal(content, options)
      dialog = ref.componentInstance
      return ref
    })
    const trash = jest
      .spyOn(documentService, 'deleteDocuments')
      .mockReturnValue(of({ result: 'OK', task_id: 't' }))
    click('d:11')
    key('Delete')
    expect(dialog.message).toContain('trash')
    dialog.confirmClicked.emit()
    expect(trash).toHaveBeenCalledWith({ documents: [11] })
  })

  it('searches the open folder and its subfolders and shows where results are', () => {
    open('Egypt/Nile Bay')
    jest
      .spyOn(folderService, 'subtreeParams')
      .mockReturnValue({ storage_path__id__in: '1,2,3' })
    listDocuments.mockReturnValue(of([deeds[0]]))
    component.searchText.set(' assets ')
    component.search()
    expect(listDocuments).toHaveBeenLastCalledWith(
      { storage_path__id__in: '1,2,3' },
      'assets'
    )
    const rows = component.rows()
    expect(rows.map((r) => r.name)).toEqual(['Assets', 'Title deed - Plot 9'])
    const doc = rows[1] as any
    expect(component.pathLabel(doc.location)).toEqual(
      'Egypt › Nile Bay › Assets › Title deeds'
    )
    component.openFileLocation(doc)
    expect(router.navigate).toHaveBeenLastCalledWith(['folders'], {
      queryParams: { path: 'Egypt/Nile Bay/Assets/Title deeds' },
      replaceUrl: false,
    })
    component.clearSearch()
    expect(component.activeSearch()).toEqual('')
  })

  it('downloads a single file directly and folders as a zip', () => {
    open('Egypt/Nile Bay/Assets/Title deeds')
    jest
      .spyOn(documentService, 'getDownloadUrl')
      .mockReturnValue('http://x/download')
    const clickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {})
    click('d:11')
    component.download()
    expect(clickSpy).toHaveBeenCalled()

    const bulk = jest
      .spyOn(documentService, 'bulkDownload')
      .mockReturnValue(of(new Blob()))
    component.selection.set(new Set())
    component.download()
    expect(bulk).toHaveBeenCalledWith(
      { documents: [11, 12, 13] },
      'originals',
      true
    )

    listDocuments.mockReturnValue(of([]))
    const error = jest.spyOn(toastService, 'showError')
    component.download()
    expect(error).toHaveBeenCalledWith('There are no files to download here.')
  })

  it('shows a context menu and closes it on outside clicks', () => {
    open('Egypt/Nile Bay/Assets/Title deeds')
    const row = component.rows()[1]
    const event = new MouseEvent('contextmenu', { clientX: 10, clientY: 20 })
    component.onRowContextMenu(row, event)
    expect(component.contextMenu()).toEqual({ x: 10, y: 20, row })
    expect(component.isSelected(row)).toBe(true)
    fixture.detectChanges()
    expect(
      fixture.nativeElement.querySelector('.folder-context-menu')
    ).not.toBeNull()
    component.onOutsideClick()
    expect(component.contextMenu()).toBeNull()
    component.onBackgroundContextMenu(new MouseEvent('contextmenu'))
    expect(component.selection().size).toEqual(0)
    component.onTreeContextMenu(
      folderService.find('Egypt'),
      new MouseEvent('contextmenu')
    )
    expect(component.contextMenu().treeFolder.name).toEqual('Egypt')
  })

  it('ignores shortcuts while typing in a field or a dialog is open', () => {
    open('Egypt/Nile Bay/Assets/Title deeds')
    const input = document.createElement('input')
    const event = new KeyboardEvent('keydown', { key: 'a', ctrlKey: true })
    Object.defineProperty(event, 'target', { value: input })
    component.onKeyDown(event)
    expect(component.selection().size).toEqual(0)
  })

  it('refreshes when documents change elsewhere', () => {
    const websocket = TestBed.inject(WebsocketStatusService)
    const reload = jest.spyOn(folderService, 'reload')
    reload.mockClear()
    ;(websocket as any).documentDeletedSubject.next(true)
    expect(reload).toHaveBeenCalled()
  })
})
