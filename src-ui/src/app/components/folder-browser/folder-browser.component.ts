import { NgTemplateOutlet } from '@angular/common'
import {
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  OnDestroy,
  OnInit,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { FormsModule } from '@angular/forms'
import { ActivatedRoute, Router } from '@angular/router'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { saveAs } from 'file-saver'
import { Observable, concat, forkJoin, of } from 'rxjs'
import { filter, last, map, switchMap } from 'rxjs/operators'
import { Document } from 'src/app/data/document'
import { DocumentType } from 'src/app/data/document-type'
import { PaperlessTaskStatus } from 'src/app/data/paperless-task'
import { CustomDatePipe } from 'src/app/pipes/custom-date.pipe'
import { FolderService, UNFILED_PATH } from 'src/app/services/folder.service'
import {
  PermissionAction,
  PermissionType,
  PermissionsService,
} from 'src/app/services/permissions.service'
import { DocumentTypeService } from 'src/app/services/rest/document-type.service'
import { DocumentService } from 'src/app/services/rest/document.service'
import { ToastService } from 'src/app/services/toast.service'
import { UploadDocumentsService } from 'src/app/services/upload-documents.service'
import { WebsocketStatusService } from 'src/app/services/websocket-status.service'
import {
  FolderNode,
  compareFolderNames,
  folderAncestry,
  folderAndDescendants,
  isSameOrInside,
  joinFolderPath,
  replaceFolderPrefix,
  splitFolderPath,
} from 'src/app/utils/folder-tree'
import { BootstrapIconComponent } from '../common/bootstrap-icon/bootstrap-icon.component'
import { ConfirmDialogComponent } from '../common/confirm-dialog/confirm-dialog.component'
import { PageHeaderComponent } from '../common/page-header/page-header.component'
import { TagComponent } from '../common/tag/tag.component'
import { MoveToFolderDialogComponent } from './move-to-folder-dialog/move-to-folder-dialog.component'

export interface FolderRow {
  kind: 'folder'
  key: string
  name: string
  folder: FolderNode
}

export interface DocumentRow {
  kind: 'document'
  key: string
  name: string
  document: Document
  /** The folder the document is in; shown in search results */
  location?: FolderNode
}

export type BrowserRow = FolderRow | DocumentRow

export type FolderSortField = 'name' | 'created' | 'document_type' | 'pages'

interface ContextMenu {
  x: number
  y: number
  /** null when the menu is for the folder's empty space */
  row: BrowserRow | null
  /** set when the menu is for a folder in the tree */
  treeFolder?: FolderNode
}

/** Remembered between visits, so closing a document returns to its folder */
let lastOpenedPath: string = null

const folderKey = (node: FolderNode) => `f:${node.path.toLocaleLowerCase()}`
const documentKey = (id: number) => `d:${id}`

/**
 * An Explorer-style view of the folders (storage paths): a folder tree on the
 * left and the open folder's contents on the right.
 */
@Component({
  selector: 'pngx-folder-browser',
  templateUrl: './folder-browser.component.html',
  styleUrls: ['./folder-browser.component.scss'],
  imports: [
    BootstrapIconComponent,
    CustomDatePipe,
    FormsModule,
    NgTemplateOutlet,
    PageHeaderComponent,
    TagComponent,
  ],
})
export class FolderBrowserComponent implements OnInit, OnDestroy {
  private readonly route = inject(ActivatedRoute)
  private readonly router = inject(Router)
  private readonly destroyRef = inject(DestroyRef)
  private readonly modalService = inject(NgbModal)
  private readonly toastService = inject(ToastService)
  private readonly documentService = inject(DocumentService)
  private readonly documentTypeService = inject(DocumentTypeService)
  private readonly permissionsService = inject(PermissionsService)
  private readonly uploadDocumentsService = inject(UploadDocumentsService)
  private readonly websocketStatusService = inject(WebsocketStatusService)
  readonly folderService = inject(FolderService)

  readonly UNFILED_PATH = UNFILED_PATH

  private readonly fileInput =
    viewChild<ElementRef<HTMLInputElement>>('fileInput')
  private readonly renameInput =
    viewChild<ElementRef<HTMLInputElement>>('renameInput')
  private readonly searchInput =
    viewChild<ElementRef<HTMLInputElement>>('searchInput')

  readonly currentPath = signal<string>('')
  readonly documents = signal<Document[]>([])
  readonly loadingDocuments = signal<boolean>(false)
  readonly unfiledCount = signal<number>(0)
  readonly documentTypes = signal<Map<number, DocumentType>>(new Map())

  readonly searchText = signal<string>('')
  readonly activeSearch = signal<string>('')

  readonly selection = signal<Set<string>>(new Set())
  private anchorKey: string = null
  /** Selected after the next load, e.g. a new folder or "open file location" */
  private pendingSelection: string[] = []
  private pendingRename: string = null

  readonly cutKeys = signal<Set<string>>(new Set())
  private cutRows: BrowserRow[] = []

  readonly renamingKey = signal<string>(null)
  readonly renameValue = signal<string>('')
  readonly renameError = signal<string>(null)

  readonly expanded = signal<Set<string>>(new Set())
  readonly dragOverKey = signal<string>(null)
  private dragRows: BrowserRow[] = null
  private expandTimer: ReturnType<typeof setTimeout>

  readonly contextMenu = signal<ContextMenu>(null)
  readonly busyMessage = signal<string>(null)

  readonly sortField = signal<FolderSortField>('name')
  readonly sortReverse = signal<boolean>(false)

  readonly canCreateFolder = this.can(
    PermissionAction.Add,
    PermissionType.StoragePath
  )
  readonly canChangeFolder = this.can(
    PermissionAction.Change,
    PermissionType.StoragePath
  )
  readonly canDeleteFolder = this.can(
    PermissionAction.Delete,
    PermissionType.StoragePath
  )
  readonly canChangeDocument = this.can(
    PermissionAction.Change,
    PermissionType.Document
  )
  readonly canDeleteDocument = this.can(
    PermissionAction.Delete,
    PermissionType.Document
  )
  readonly canUpload = this.can(PermissionAction.Add, PermissionType.Document)

  readonly unfiledNode = computed<FolderNode>(() => ({
    name: $localize`Unfiled`,
    path: UNFILED_PATH,
    children: [],
    parent: this.folderService.tree(),
    documentCount: this.unfiledCount(),
    totalCount: this.unfiledCount(),
  }))

  readonly isUnfiled = computed(() => this.currentPath() === UNFILED_PATH)

  /** The open folder; null while loading or if it doesn't exist */
  readonly current = computed<FolderNode>(() => {
    if (this.isUnfiled()) return this.unfiledNode()
    return (
      this.folderService.tree() && this.folderService.find(this.currentPath())
    )
  })

  readonly ancestry = computed<FolderNode[]>(() =>
    this.isUnfiled()
      ? [this.unfiledNode()]
      : this.current()
        ? folderAncestry(this.current())
        : []
  )

  readonly title = computed(() => this.current()?.name || $localize`Folders`)

  /** Folder of each storage path, to show where search results live */
  private readonly folderByStoragePath = computed(() => {
    const result = new Map<number, FolderNode>()
    for (const node of folderAndDescendants(this.folderService.tree())) {
      if (node.storagePath) result.set(node.storagePath.id, node)
    }
    return result
  })

  readonly rows = computed<BrowserRow[]>(() => {
    const current = this.current()
    if (!current) return []
    const search = this.activeSearch().toLocaleLowerCase()
    let folders: FolderNode[]
    if (search) {
      folders = folderAndDescendants(current)
        .slice(1)
        .filter((node) => node.name.toLocaleLowerCase().includes(search))
    } else {
      folders = [...current.children]
      if (!current.path && this.unfiledCount() > 0) {
        folders.push(this.unfiledNode())
      }
    }
    const folderRows: FolderRow[] = folders.map((folder) => ({
      kind: 'folder',
      key: folderKey(folder),
      name: folder.name,
      folder,
    }))
    const documentRows: DocumentRow[] = this.documents().map((document) => ({
      kind: 'document',
      key: documentKey(document.id),
      name: document.title,
      document,
      location: search
        ? (this.folderByStoragePath().get(document.storage_path) ??
          this.unfiledNode())
        : undefined,
    }))
    const direction = this.sortReverse() ? -1 : 1
    folderRows.sort((a, b) => direction * compareFolderNames(a.name, b.name))
    documentRows.sort((a, b) => direction * this.compareDocuments(a, b))
    return [...folderRows, ...documentRows]
  })

  readonly selectedRows = computed<BrowserRow[]>(() =>
    this.rows().filter((row) => this.selection().has(row.key))
  )

  readonly selectedDocuments = computed<Document[]>(() =>
    this.selectedRows()
      .filter((row) => row.kind === 'document')
      .map((row) => (row as DocumentRow).document)
  )

  readonly selectedFolders = computed<FolderNode[]>(() =>
    this.selectedRows()
      .filter((row) => row.kind === 'folder')
      .map((row) => (row as FolderRow).folder)
      .filter((folder) => folder.path !== UNFILED_PATH)
  )

  constructor() {
    // Uploads go into the open folder while this page is shown.
    effect(() => {
      const current = this.current()
      this.uploadDocumentsService.uploadTarget.set(
        current && current.path && current.path !== UNFILED_PATH
          ? {
              label: current.name,
              storagePathId: () =>
                this.folderService.ensureStoragePath(current),
            }
          : null
      )
    })
  }

  private can(action: PermissionAction, type: PermissionType): boolean {
    return this.permissionsService.currentUserCan(action, type)
  }

  ngOnInit(): void {
    this.documentTypeService
      .listAll()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((result) =>
        this.documentTypes.set(new Map(result.results.map((t) => [t.id, t])))
      )

    this.route.queryParamMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        if (!params.has('path') && !params.has('unfiled') && lastOpenedPath) {
          this.navigateTo(lastOpenedPath, true)
          return
        }
        const path = params.has('unfiled')
          ? UNFILED_PATH
          : splitFolderPath(params.get('path') ?? '').join('/')
        lastOpenedPath = path
        const changed = path !== this.currentPath()
        this.currentPath.set(path)
        if (changed) {
          this.activeSearch.set('')
          this.searchText.set('')
          this.selection.set(new Set())
          this.anchorKey = null
          this.cancelRename()
        }
        if (params.has('select')) {
          // "Show in folder" from a document: select it, like Explorer
          this.pendingSelection = [`d:${params.get('select')}`]
        }
        this.expandAncestors()
        this.refresh(false)
      })

    this.websocketStatusService
      .onDocumentConsumptionFinished()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.refresh())

    this.websocketStatusService
      .onDocumentDeleted()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.refresh())

    this.websocketStatusService
      .onBulkOperationStatus()
      .pipe(
        filter((status) => status.status === PaperlessTaskStatus.Success),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe(() => this.refresh())
  }

  ngOnDestroy(): void {
    this.uploadDocumentsService.uploadTarget.set(null)
    clearTimeout(this.expandTimer)
  }

  // Navigation

  navigateTo(path: string, replaceUrl = false) {
    const queryParams =
      path === UNFILED_PATH ? { unfiled: 1 } : { path: path ?? '' }
    this.router.navigate(['folders'], { queryParams, replaceUrl })
  }

  openFolder(node: FolderNode) {
    this.navigateTo(node.path)
  }

  group() {
    const current = this.current()
    if (!current || !current.path) return
    this.pendingSelection = [folderKey(current)]
    this.navigateTo(this.isUnfiled() ? '' : (current.parent?.path ?? ''))
  }

  openRow(row: BrowserRow) {
    if (row.kind === 'folder') {
      this.openFolder(row.folder)
    } else {
      this.router.navigate(['documents', row.document.id])
    }
  }

  /** Opens the folder that holds a search result and selects it there. */
  openFileLocation(row: BrowserRow) {
    const location = row.kind === 'document' ? row.location : row.folder.parent
    if (!location) return
    this.pendingSelection = [row.key]
    this.navigateTo(location.path)
  }

  // Loading

  refresh(reloadTree = true) {
    const tree$ =
      reloadTree || !this.folderService.tree().children.length
        ? this.folderService.reload()
        : of(this.folderService.tree())
    this.loadingDocuments.set(true)
    tree$
      .pipe(
        switchMap(() =>
          forkJoin([
            this.loadDocuments(),
            this.documentService
              .list(1, 1, null, null, {
                storage_path__isnull: 1,
                fields: 'id',
              })
              .pipe(map((result) => result.count)),
          ])
        ),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe({
        next: ([documents, unfiled]) => {
          this.documents.set(documents)
          this.unfiledCount.set(unfiled)
          this.loadingDocuments.set(false)
          this.expandAncestors()
          this.applyPendingSelection()
        },
        error: (error) => {
          this.loadingDocuments.set(false)
          this.toastService.showError($localize`Error loading folders`, error)
        },
      })
  }

  private loadDocuments(): Observable<Document[]> {
    const current = this.current()
    if (!current) return of([])
    const search = this.activeSearch()
    if (search) {
      return this.folderService.listDocuments(
        this.folderService.subtreeParams(current),
        search
      )
    }
    if (!current.path) return of([])
    if (!current.storagePath && current.path !== UNFILED_PATH) return of([])
    return this.folderService.listDocuments(
      this.folderService.directParams(current)
    )
  }

  private applyPendingSelection() {
    if (this.pendingSelection.length) {
      const keys = new Set(
        this.pendingSelection.filter((key) =>
          this.rows().some((row) => row.key === key)
        )
      )
      this.selection.set(keys)
      this.anchorKey = [...keys][0] ?? null
      this.pendingSelection = []
      setTimeout(() => this.scrollToSelection())
    }
    if (this.pendingRename) {
      const row = this.rows().find((r) => r.key === this.pendingRename)
      this.pendingRename = null
      if (row) this.startRename(row)
    }
  }

  private scrollToSelection() {
    document
      .querySelector('.folder-browser-list tr.selected')
      ?.scrollIntoView({ block: 'nearest' })
  }

  // Search

  search() {
    this.activeSearch.set(this.searchText().trim())
    this.selection.set(new Set())
    this.refresh(false)
  }

  clearSearch() {
    this.searchText.set('')
    if (this.activeSearch()) {
      this.activeSearch.set('')
      this.refresh(false)
    }
  }

  // Sorting

  sortBy(field: FolderSortField) {
    if (this.sortField() === field) {
      this.sortReverse.set(!this.sortReverse())
    } else {
      this.sortField.set(field)
      this.sortReverse.set(false)
    }
  }

  private compareDocuments(a: DocumentRow, b: DocumentRow): number {
    switch (this.sortField()) {
      case 'created':
        return (a.document.created ?? '').localeCompare(
          b.document.created ?? ''
        )
      case 'document_type':
        return compareFolderNames(
          this.documentTypeName(a.document),
          this.documentTypeName(b.document)
        )
      case 'pages':
        return (a.document.page_count ?? 0) - (b.document.page_count ?? 0)
      default:
        return compareFolderNames(a.name, b.name)
    }
  }

  documentTypeName(document: Document): string {
    return this.documentTypes().get(document.document_type)?.name ?? ''
  }

  // Tree

  isExpanded(node: FolderNode): boolean {
    return this.expanded().has(node.path.toLocaleLowerCase())
  }

  toggleExpanded(node: FolderNode, event?: Event) {
    event?.stopPropagation()
    const expanded = new Set(this.expanded())
    const key = node.path.toLocaleLowerCase()
    if (expanded.has(key)) expanded.delete(key)
    else expanded.add(key)
    this.expanded.set(expanded)
  }

  private expandAncestors() {
    const current = this.current()
    if (!current || this.isUnfiled()) return
    const expanded = new Set(this.expanded())
    // like Explorer's "expand to open folder": the open folder and its parents
    let node = current
    while (node && node.path) {
      expanded.add(node.path.toLocaleLowerCase())
      node = node.parent
    }
    this.expanded.set(expanded)
  }

  isCurrent(node: FolderNode): boolean {
    return (
      (node.path === UNFILED_PATH && this.isUnfiled()) ||
      (!this.isUnfiled() &&
        node.path.toLocaleLowerCase() ===
          this.currentPath().toLocaleLowerCase())
    )
  }

  // Selection

  isSelected(row: BrowserRow): boolean {
    return this.selection().has(row.key)
  }

  onRowClick(row: BrowserRow, event: MouseEvent) {
    this.closeContextMenu()
    if (this.renamingKey() === row.key) return
    const keys = this.rows().map((r) => r.key)
    if (event.shiftKey && this.anchorKey && keys.includes(this.anchorKey)) {
      const from = keys.indexOf(this.anchorKey)
      const to = keys.indexOf(row.key)
      const range = keys.slice(Math.min(from, to), Math.max(from, to) + 1)
      const selection =
        event.ctrlKey || event.metaKey
          ? new Set([...this.selection(), ...range])
          : new Set(range)
      this.selection.set(selection)
    } else if (event.ctrlKey || event.metaKey) {
      const selection = new Set(this.selection())
      if (selection.has(row.key)) selection.delete(row.key)
      else selection.add(row.key)
      this.selection.set(selection)
      this.anchorKey = row.key
    } else {
      this.selection.set(new Set([row.key]))
      this.anchorKey = row.key
    }
  }

  onBackgroundClick(event: MouseEvent) {
    this.closeContextMenu()
    if (event.target === event.currentTarget) {
      this.selection.set(new Set())
    }
  }

  selectAll() {
    this.selection.set(new Set(this.rows().map((row) => row.key)))
  }

  private moveSelection(step: number, extend: boolean) {
    const rows = this.rows()
    if (!rows.length) return
    const keys = rows.map((r) => r.key)
    const focused = [...this.selection()].pop()
    let index = focused ? keys.indexOf(focused) + step : step > 0 ? 0 : -1
    index = Math.max(0, Math.min(keys.length - 1, index))
    if (extend && this.anchorKey) {
      const from = keys.indexOf(this.anchorKey)
      const range = keys.slice(Math.min(from, index), Math.max(from, index) + 1)
      // keep the moving end last, so the next step continues from it
      const ordered = from <= index ? range : range.reverse()
      this.selection.set(new Set(ordered))
    } else {
      this.selection.set(new Set([keys[index]]))
      this.anchorKey = keys[index]
    }
    setTimeout(() => this.scrollToSelection())
  }

  // Context menu

  onRowContextMenu(row: BrowserRow, event: MouseEvent) {
    event.preventDefault()
    event.stopPropagation()
    if (!this.isSelected(row)) {
      this.selection.set(new Set([row.key]))
      this.anchorKey = row.key
    }
    this.contextMenu.set({ ...this.menuPosition(event), row })
  }

  onBackgroundContextMenu(event: MouseEvent) {
    event.preventDefault()
    this.selection.set(new Set())
    this.contextMenu.set({ ...this.menuPosition(event), row: null })
  }

  onTreeContextMenu(node: FolderNode, event: MouseEvent) {
    event.preventDefault()
    event.stopPropagation()
    this.contextMenu.set({
      ...this.menuPosition(event),
      row: null,
      treeFolder: node,
    })
  }

  /** Keeps the menu inside the window, like a native context menu */
  private menuPosition(event: MouseEvent): { x: number; y: number } {
    return {
      x: Math.max(0, Math.min(event.clientX, window.innerWidth - 240)),
      y: Math.max(0, Math.min(event.clientY, window.innerHeight - 340)),
    }
  }

  closeContextMenu() {
    if (this.contextMenu()) this.contextMenu.set(null)
  }

  @HostListener('document:click')
  @HostListener('window:resize')
  @HostListener('window:blur')
  onOutsideClick() {
    this.closeContextMenu()
  }

  // Keyboard

  @HostListener('document:keydown', ['$event'])
  onKeyDown(event: KeyboardEvent) {
    if (this.modalService.hasOpenModals()) return
    const target = event.target as HTMLElement
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable)
    ) {
      return
    }
    const ctrl = event.ctrlKey || event.metaKey
    const key = event.key
    let handled = true
    if (ctrl && key.toLowerCase() === 'a') this.selectAll()
    else if (ctrl && key.toLowerCase() === 'x') this.cut()
    else if (ctrl && key.toLowerCase() === 'v') this.paste(this.current())
    else if (ctrl && key.toLowerCase() === 'f')
      this.searchInput()?.nativeElement.focus()
    else if (key === 'Enter' && this.selectedRows().length === 1)
      this.openRow(this.selectedRows()[0])
    else if (key === 'F2' && this.selectedRows().length === 1)
      this.startRename(this.selectedRows()[0])
    else if (key === 'Delete') this.deleteSelection()
    else if (key === 'Backspace' || (event.altKey && key === 'ArrowUp'))
      this.group()
    else if (key === 'ArrowDown') this.moveSelection(1, event.shiftKey)
    else if (key === 'ArrowUp') this.moveSelection(-1, event.shiftKey)
    else if (key === 'Escape') {
      this.closeContextMenu()
      this.cutKeys.set(new Set())
      this.cutRows = []
      this.selection.set(new Set())
    } else handled = false
    if (handled) event.preventDefault()
  }

  // Rename and new folder

  canRename(row: BrowserRow): boolean {
    if (!row) return false
    if (row.kind === 'folder') {
      return this.canChangeFolder && row.folder.path !== UNFILED_PATH
    }
    return this.canChangeDocument && row.document.user_can_change !== false
  }

  startRename(row: BrowserRow) {
    this.closeContextMenu()
    if (!this.canRename(row)) return
    this.selection.set(new Set([row.key]))
    this.renamingKey.set(row.key)
    this.renameValue.set(row.name)
    this.renameError.set(null)
    setTimeout(() => {
      const input = this.renameInput()?.nativeElement
      input?.focus()
      input?.select()
    })
  }

  cancelRename() {
    this.renamingKey.set(null)
    this.renameError.set(null)
  }

  onRenameKeyDown(event: KeyboardEvent) {
    event.stopPropagation()
    if (event.key === 'Enter') {
      event.preventDefault()
      this.commitRename()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      this.cancelRename()
    }
  }

  commitRename() {
    const key = this.renamingKey()
    const row = this.rows().find((r) => r.key === key)
    if (!row) return this.cancelRename()
    const value = this.renameValue().trim()
    if (value === row.name) return this.cancelRename()
    if (row.kind === 'folder') {
      this.renamingKey.set(null)
      this.busyMessage.set($localize`Renaming "${row.name}"...`)
      this.folderService.renameFolder(row.folder, value).subscribe({
        next: (newPath) => {
          this.busyMessage.set(null)
          const oldPath = row.folder.path
          this.pendingSelection = [`f:${newPath.toLocaleLowerCase()}`]
          if (isSameOrInside(this.currentPath(), oldPath)) {
            this.navigateTo(
              replaceFolderPrefix(this.currentPath(), oldPath, newPath),
              true
            )
          }
          this.refresh()
        },
        error: (error) => this.showFailure(error, row),
      })
    } else {
      if (!value) return this.cancelRename()
      this.renamingKey.set(null)
      this.documentService
        .patch({ id: row.document.id, title: value } as Document)
        .subscribe({
          next: () => {
            this.pendingSelection = [row.key]
            this.refresh(false)
          },
          error: (error) => this.showFailure(error, row),
        })
    }
  }

  private showFailure(error: any, renameRow?: BrowserRow) {
    this.busyMessage.set(null)
    const message =
      error instanceof Error
        ? error.message
        : (error?.error?.name?.[0] ??
          error?.error?.detail ??
          $localize`Something went wrong.`)
    if (renameRow) {
      // keep the name box open so the user can correct it, like Explorer
      this.renamingKey.set(renameRow.key)
      this.renameError.set(message)
      setTimeout(() => this.renameInput()?.nativeElement.focus())
    } else {
      this.toastService.showError(message)
    }
    this.refresh()
  }

  newFolder(parent: FolderNode = this.current()) {
    this.closeContextMenu()
    if (!parent || parent.path === UNFILED_PATH || !this.canCreateFolder) return
    const base = $localize`New folder`
    let name = base
    for (
      let n = 2;
      parent.children.some((c) => compareFolderNames(c.name, name) === 0);
      n++
    ) {
      name = `${base} (${n})`
    }
    this.folderService.createFolder(parent, name).subscribe({
      next: (path) => {
        const key = `f:${path.toLocaleLowerCase()}`
        if (parent === this.current()) {
          this.pendingSelection = [key]
          this.pendingRename = key
          this.refresh()
        } else {
          this.pendingSelection = [key]
          this.pendingRename = key
          this.navigateTo(parent.path)
          this.folderService.reload().subscribe()
        }
      },
      error: (error) => this.showFailure(error),
    })
  }

  // Cut, paste, move

  cut(rows: BrowserRow[] = this.selectedRows()) {
    this.closeContextMenu()
    const movable = rows.filter((row) => this.canMove(row))
    if (!movable.length) return
    this.cutRows = movable
    this.cutKeys.set(new Set(movable.map((row) => row.key)))
  }

  readonly canPaste = computed(() => this.cutKeys().size > 0)

  isCut(row: BrowserRow): boolean {
    return this.cutKeys().has(row.key)
  }

  paste(target: FolderNode) {
    this.closeContextMenu()
    if (!this.cutRows.length || !target) return
    const rows = this.cutRows
    this.cutRows = []
    this.cutKeys.set(new Set())
    this.moveRows(rows, target)
  }

  canMove(row: BrowserRow): boolean {
    if (row.kind === 'folder') {
      return this.canChangeFolder && row.folder.path !== UNFILED_PATH
    }
    return this.canChangeDocument && row.document.user_can_change !== false
  }

  openMoveDialog(rows: BrowserRow[] = this.selectedRows()) {
    this.closeContextMenu()
    const movable = rows.filter((row) => this.canMove(row))
    if (!movable.length) return
    const modal = this.modalService.open(MoveToFolderDialogComponent, {
      backdrop: 'static',
    })
    const dialog = modal.componentInstance as MoveToFolderDialogComponent
    dialog.root = this.folderService.tree()
    dialog.unfiled = movable.every((row) => row.kind === 'document')
      ? this.unfiledNode()
      : null
    dialog.itemCount = movable.length
    dialog.initialPath = this.isUnfiled() ? '' : this.currentPath()
    dialog.disabledPaths = movable
      .filter((row) => row.kind === 'folder')
      .map((row) => (row as FolderRow).folder.path)
    dialog.confirmed.subscribe((target: FolderNode) => {
      modal.close()
      this.moveRows(movable, target)
    })
  }

  /** Moves documents and folders into `target`, then refreshes. */
  moveRows(rows: BrowserRow[], target: FolderNode) {
    const folders = rows
      .filter((row) => row.kind === 'folder')
      .map((row) => (row as FolderRow).folder)
      .filter((folder) => folder.path !== UNFILED_PATH)
    const documents = rows
      .filter((row) => row.kind === 'document')
      .map((row) => (row as DocumentRow).document)
      .filter((document) =>
        target.path === UNFILED_PATH
          ? document.storage_path !== null
          : !target.storagePath ||
            document.storage_path !== target.storagePath.id
      )
    for (const folder of folders) {
      if (isSameOrInside(target.path, folder.path)) {
        this.toastService.showError(
          $localize`Can't move "${folder.name}": the destination folder is a subfolder of the source folder.`
        )
        return
      }
    }
    const steps: Observable<unknown>[] = []
    if (documents.length) {
      steps.push(
        this.folderService.moveDocuments(
          documents.map((d) => d.id),
          target
        )
      )
    }
    for (const folder of folders) {
      if (folder.parent === target) continue
      steps.push(this.folderService.moveFolder(folder, target))
    }
    if (!steps.length) return
    const count = documents.length + folders.length
    this.busyMessage.set(
      count === 1
        ? $localize`Moving 1 item to "${target.name}"...`
        : $localize`Moving ${count} items to "${target.name}"...`
    )
    // Hide moved documents right away; the reload confirms it.
    if (documents.length && target !== this.current()) {
      const moved = new Set(documents.map((d) => d.id))
      this.documents.set(this.documents().filter((d) => !moved.has(d.id)))
    }
    concat(...steps)
      .pipe(last())
      .subscribe({
        next: () => {
          this.busyMessage.set(null)
          this.toastService.showInfo(
            count === 1
              ? $localize`Moved 1 item to "${target.name}".`
              : $localize`Moved ${count} items to "${target.name}".`
          )
          // keep whatever the user selected while the move was running
          const moved = new Set(rows.map((row) => row.key))
          this.selection.update(
            (selection) =>
              new Set([...selection].filter((key) => !moved.has(key)))
          )
          this.refresh()
        },
        error: (error) => this.showFailure(error),
      })
  }

  // Drag and drop

  onDragStart(row: BrowserRow, event: DragEvent) {
    if (this.renamingKey() === row.key) return
    if (!this.isSelected(row)) {
      this.selection.set(new Set([row.key]))
      this.anchorKey = row.key
    }
    const rows = this.selectedRows().filter((r) => this.canMove(r))
    if (!rows.length) {
      event.preventDefault()
      return
    }
    this.dragRows = rows
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-paperless-folder-items', 'move')
    if (rows.length > 1) {
      const ghost = document.createElement('div')
      ghost.className = 'folder-drag-ghost'
      ghost.textContent = $localize`${rows.length} items`
      document.body.appendChild(ghost)
      event.dataTransfer.setDragImage(ghost, 10, 10)
      setTimeout(() => ghost.remove())
    }
  }

  onDragEnd() {
    this.dragRows = null
    this.dragOverKey.set(null)
    clearTimeout(this.expandTimer)
  }

  private canDropOn(target: FolderNode): boolean {
    if (!this.dragRows || !target) return false
    return this.dragRows.every((row) => {
      if (row.kind === 'document') return target.path !== ''
      return (
        target.path !== UNFILED_PATH &&
        !isSameOrInside(target.path, row.folder.path)
      )
    })
  }

  onDragOver(target: FolderNode, event: DragEvent, expandOnHover = false) {
    if (!this.canDropOn(target)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    const key = `drop:${target.path.toLocaleLowerCase()}`
    if (this.dragOverKey() !== key) {
      this.dragOverKey.set(key)
      clearTimeout(this.expandTimer)
      if (expandOnHover && target.children.length && !this.isExpanded(target)) {
        this.expandTimer = setTimeout(() => this.toggleExpanded(target), 700)
      }
    }
  }

  onDragLeave(target: FolderNode, event: DragEvent) {
    const related = event.relatedTarget as Node
    if (related && (event.currentTarget as Node).contains(related)) return
    if (this.dragOverKey() === `drop:${target.path.toLocaleLowerCase()}`) {
      this.dragOverKey.set(null)
      clearTimeout(this.expandTimer)
    }
  }

  isDropTarget(target: FolderNode): boolean {
    return this.dragOverKey() === `drop:${target.path.toLocaleLowerCase()}`
  }

  onDrop(target: FolderNode, event: DragEvent) {
    if (!this.canDropOn(target)) return
    event.preventDefault()
    event.stopPropagation()
    const rows = this.dragRows
    this.onDragEnd()
    this.moveRows(rows, target)
  }

  // Delete

  deleteSelection(rows: BrowserRow[] = this.selectedRows()) {
    this.closeContextMenu()
    const folders = rows
      .filter((row) => row.kind === 'folder')
      .map((row) => (row as FolderRow).folder)
      .filter((folder) => folder.path !== UNFILED_PATH)
    const documents = rows
      .filter((row) => row.kind === 'document')
      .map((row) => (row as DocumentRow).document)
    if (folders.length && !this.canDeleteFolder) return
    if (documents.length && !this.canDeleteDocument) return
    if (!folders.length && !documents.length) return
    const notEmpty = folders.filter((folder) => folder.totalCount > 0)
    if (notEmpty.length) {
      const modal = this.modalService.open(ConfirmDialogComponent)
      const dialog = modal.componentInstance as ConfirmDialogComponent
      dialog.title = $localize`Folder isn't empty`
      dialog.messageBold =
        notEmpty.length === 1
          ? $localize`"${notEmpty[0].name}" still contains ${notEmpty[0].totalCount} file(s).`
          : $localize`${notEmpty.length} of the selected folders still contain files.`
      dialog.message = $localize`To protect the archive, only empty folders can be deleted. Move or delete the files inside first.`
      dialog.btnCaption = $localize`OK`
      dialog.cancelBtnClass = 'd-none'
      dialog.confirmClicked.subscribe(() => modal.close())
      return
    }
    const modal = this.modalService.open(ConfirmDialogComponent)
    const dialog = modal.componentInstance as ConfirmDialogComponent
    const total = folders.length + documents.length
    dialog.title =
      total === 1 ? $localize`Delete item` : $localize`Delete ${total} items`
    dialog.messageBold =
      total === 1
        ? $localize`Are you sure you want to delete "${(folders[0]?.name ?? documents[0]?.title) as string}"?`
        : $localize`Are you sure you want to delete these ${total} items?`
    dialog.message = documents.length
      ? $localize`Files go to the trash, where they can be restored.`
      : ''
    dialog.btnClass = 'btn-danger'
    dialog.btnCaption = $localize`Delete`
    dialog.confirmClicked.subscribe(() => {
      dialog.buttonsEnabled.set(false)
      const steps: Observable<unknown>[] = folders.map((folder) =>
        this.folderService.deleteFolder(folder)
      )
      if (documents.length) {
        steps.push(
          this.documentService.deleteDocuments({
            documents: documents.map((d) => d.id),
          })
        )
      }
      concat(...steps)
        .pipe(last())
        .subscribe({
          next: () => {
            modal.close()
            if (documents.length) {
              const deleted = new Set(documents.map((d) => d.id))
              this.documents.set(
                this.documents().filter((d) => !deleted.has(d.id))
              )
            }
            this.selection.set(new Set())
            this.refresh()
          },
          error: (error) => {
            modal.close()
            this.showFailure(error)
          },
        })
    })
  }

  // Upload and download

  chooseFilesToUpload() {
    this.closeContextMenu()
    this.fileInput()?.nativeElement.click()
  }

  onFilesChosen(event: Event) {
    const input = event.target as HTMLInputElement
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (files.length) this.uploadDocumentsService.uploadFiles(files)
  }

  download(rows: BrowserRow[] = this.selectedRows()) {
    this.closeContextMenu()
    if (rows.length === 1 && rows[0].kind === 'document') {
      const link = document.createElement('a')
      link.href = this.documentService.getDownloadUrl(rows[0].document.id, true)
      link.click()
      return
    }
    const folders = rows.length
      ? rows
          .filter((row) => row.kind === 'folder')
          .map((row) => (row as FolderRow).folder)
      : [this.current()]
    const documentIds = rows
      .filter((row) => row.kind === 'document')
      .map((row) => (row as DocumentRow).document.id)
    const zipName =
      (folders.length === 1 && !documentIds.length
        ? folders[0].name
        : this.current()?.name
      )?.replace(/\.+$/, '') || $localize`Folders`
    this.busyMessage.set($localize`Preparing "${zipName}.zip"...`)
    forkJoin([
      of(documentIds),
      ...folders.map((folder) =>
        this.folderService
          .listDocuments(this.folderService.subtreeParams(folder))
          .pipe(map((docs) => docs.map((d) => d.id)))
      ),
    ])
      .pipe(
        map((lists) => [...new Set(lists.flat())]),
        switchMap((ids) => {
          if (!ids.length) {
            throw new Error($localize`There are no files to download here.`)
          }
          return this.documentService.bulkDownload(
            { documents: ids },
            'originals',
            true
          )
        })
      )
      .subscribe({
        next: (blob) => {
          this.busyMessage.set(null)
          saveAs(blob as Blob, `${zipName}.zip`)
        },
        error: (error) => this.showFailure(error),
      })
  }

  downloadFolder(node: FolderNode) {
    this.download([
      { kind: 'folder', key: folderKey(node), name: node.name, folder: node },
    ])
  }

  // Display helpers

  readonly searchPlaceholder = computed(() =>
    this.current()?.path
      ? $localize`Search in "${this.current().name}"`
      : $localize`Search all folders`
  )

  readonly searchScope = computed(() =>
    this.current()?.path
      ? $localize`"${this.current().name}" and its subfolders`
      : $localize`all folders`
  )

  documentIcon(document: Document): string {
    return document.mime_type === 'application/pdf'
      ? 'file-earmark-pdf'
      : 'file-earmark'
  }

  pathLabel(node: FolderNode): string {
    if (!node) return ''
    if (node.path === UNFILED_PATH) return node.name
    return splitFolderPath(node.path).join(' › ')
  }

  statusText = computed(() => {
    const count = this.rows().length
    const selected = this.selectedRows().length
    const items = count === 1 ? $localize`1 item` : $localize`${count} items`
    if (!selected) return items
    return selected === 1
      ? $localize`${items}, 1 selected`
      : $localize`${items}, ${selected} selected`
  })

  trackRow = (_: number, row: BrowserRow) => row.key

  joinPath = joinFolderPath
}
