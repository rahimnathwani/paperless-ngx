import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http'
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing'
import { TestBed } from '@angular/core/testing'
import { BulkOperationStatus } from '../data/bulk-operation'
import { MATCH_NONE } from '../data/matching-model'
import { PaperlessTaskStatus } from '../data/paperless-task'
import { StoragePath } from '../data/storage-path'
import { environment } from 'src/environments/environment'
import { FolderService, UNFILED_PATH } from './folder.service'
import { WebsocketStatusService } from './websocket-status.service'

const base = environment.apiBaseUrl

const storagePaths: StoragePath[] = [
  {
    id: 1,
    name: 'Egypt/Nile Bay/Assets/Title deeds',
    path: 'Egypt/Nile Bay/Assets/Title deeds/{{ title }}',
    document_count: 2,
    owner: 3,
    permissions: {
      view: { users: [4], groups: [5] },
      change: { users: [], groups: [5] },
    },
  } as any,
  {
    id: 2,
    name: 'Egypt/Nile Bay/Assets/Leases',
    path: 'Egypt/Nile Bay/Assets/Leases/{{ title }}',
    document_count: 0,
  },
  {
    id: 3,
    name: 'Egypt/Red Sea/Assets',
    path: 'Egypt/Red Sea/Assets/{{ title }}',
    document_count: 1,
  },
]

describe('FolderService', () => {
  let service: FolderService
  let http: HttpTestingController
  let websocket: WebsocketStatusService

  const loadTree = () => {
    service.reload().subscribe()
    http
      .expectOne(
        (req) =>
          req.url === `${base}storage_paths/` &&
          req.params.get('full_perms') === 'true'
      )
      .flush({ count: storagePaths.length, results: storagePaths })
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    })
    service = TestBed.inject(FolderService)
    http = TestBed.inject(HttpTestingController)
    websocket = TestBed.inject(WebsocketStatusService)
    loadTree()
  })

  afterEach(() => http.verify())

  const emitStatus = (status: BulkOperationStatus) =>
    (websocket as any).bulkOperationStatusSubject.next(status)

  it('builds the tree from storage paths', () => {
    expect(service.tree().children.map((c) => c.name)).toEqual(['Egypt'])
    expect(service.find('Egypt/Nile Bay/Assets').children.length).toEqual(2)
    expect(service.find('Egypt').totalCount).toEqual(3)
    expect(service.loading()).toBe(false)
  })

  it('builds query parameters for a folder and its subfolders', () => {
    const nileBay = service.find('Egypt/Nile Bay')
    expect(service.directParams(nileBay)).toEqual({ storage_path__id: -1 })
    expect(service.subtreeParams(nileBay)).toEqual({
      storage_path__id__in: '2,1',
    })
    expect(service.directParams(service.find('Egypt/Red Sea/Assets'))).toEqual({
      storage_path__id: 3,
    })
    const unfiled = { path: UNFILED_PATH } as any
    expect(service.directParams(unfiled)).toEqual({ storage_path__isnull: 1 })
    expect(service.subtreeParams(unfiled)).toEqual({
      storage_path__isnull: 1,
    })
    expect(service.subtreeParams(service.tree())).toEqual({})
  })

  it('lists documents with the fields the browser needs', () => {
    let result
    service
      .listDocuments({ storage_path__id: 1 }, 'deed')
      .subscribe((docs) => (result = docs))
    const req = http.expectOne((r) => r.url === `${base}documents/`)
    expect(req.request.params.get('storage_path__id')).toEqual('1')
    expect(req.request.params.get('title_content')).toEqual('deed')
    expect(req.request.params.get('fields')).toContain('storage_path')
    req.flush({ count: 1, results: [{ id: 9 }] })
    expect(result).toEqual([{ id: 9 }])
  })

  it('creates a folder that inherits permissions and never auto-matches', () => {
    let created: string
    service
      .createFolder(service.find('Egypt/Nile Bay/Assets/Title deeds'), 'Old')
      .subscribe((path) => (created = path))
    const req = http.expectOne(`${base}storage_paths/`)
    expect(req.request.method).toEqual('POST')
    expect(req.request.body).toEqual(
      expect.objectContaining({
        name: 'Egypt/Nile Bay/Assets/Title deeds/Old',
        path: 'Egypt/Nile Bay/Assets/Title deeds/Old/{{ title }}',
        matching_algorithm: MATCH_NONE,
        owner: 3,
        set_permissions: storagePaths[0]['permissions'],
      })
    )
    req.flush({ id: 10 })
    expect(created).toEqual('Egypt/Nile Bay/Assets/Title deeds/Old')
  })

  it('refuses invalid folder names without calling the server', () => {
    let error: Error
    service
      .createFolder(service.find('Egypt/Nile Bay/Assets'), 'leases')
      .subscribe({ error: (e) => (error = e) })
    expect(error.message).toContain('already a folder')
  })

  it('creates the storage path of an intermediate folder on demand', () => {
    const nileBay = service.find('Egypt/Nile Bay')
    let id: number
    service.ensureStoragePath(nileBay).subscribe((x) => (id = x))
    const req = http.expectOne(`${base}storage_paths/`)
    expect(req.request.body.name).toEqual('Egypt/Nile Bay')
    req.flush({ id: 11, name: 'Egypt/Nile Bay' })
    expect(id).toEqual(11)
    expect(nileBay.storagePath.id).toEqual(11)
    service.ensureStoragePath(nileBay).subscribe((x) => (id = x))
    expect(id).toEqual(11)
  })

  it('renames a folder and every folder below it', () => {
    let newPath: string
    service
      .renameFolder(service.find('Egypt/Nile Bay'), 'Nile Bay Holding')
      .subscribe((p) => (newPath = p))
    // one request at a time, in tree order: Assets/Leases, then Assets/Title deeds
    const first = http.expectOne(`${base}storage_paths/2/`)
    expect(first.request.body).toEqual({
      id: 2,
      name: 'Egypt/Nile Bay Holding/Assets/Leases',
      path: 'Egypt/Nile Bay Holding/Assets/Leases/{{ title }}',
    })
    expect(newPath).toBeUndefined()
    first.flush({})
    http.expectOne(`${base}storage_paths/1/`).flush({})
    expect(newPath).toEqual('Egypt/Nile Bay Holding')
  })

  it('does nothing when a folder keeps its name', () => {
    let newPath: string
    service
      .renameFolder(service.find('Egypt/Red Sea'), 'Red Sea')
      .subscribe((p) => (newPath = p))
    expect(newPath).toEqual('Egypt/Red Sea')
  })

  it('moves a folder into another folder', () => {
    let newPath: string
    service
      .moveFolder(
        service.find('Egypt/Red Sea/Assets'),
        service.find('Egypt/Nile Bay')
      )
      .subscribe({
        next: (p) => (newPath = p),
      })
    // Nile Bay already has an Assets folder
    expect(newPath).toBeUndefined()

    service
      .moveFolder(service.find('Egypt/Red Sea'), service.find('Egypt/Nile Bay'))
      .subscribe((p) => (newPath = p))
    const req = http.expectOne(`${base}storage_paths/3/`)
    expect(req.request.body.name).toEqual('Egypt/Nile Bay/Red Sea/Assets')
    req.flush({})
    expect(newPath).toEqual('Egypt/Nile Bay/Red Sea')
  })

  it('refuses to move a folder into itself or into unfiled', () => {
    const errors: string[] = []
    const nileBay = service.find('Egypt/Nile Bay')
    service
      .moveFolder(nileBay, service.find('Egypt/Nile Bay/Assets'))
      .subscribe({ error: (e) => errors.push(e.message) })
    service
      .moveFolder(nileBay, { path: UNFILED_PATH } as any)
      .subscribe({ error: (e) => errors.push(e.message) })
    expect(errors[0]).toContain('subfolder of the source folder')
    expect(errors[1]).toContain("can't be moved there")
    let same: string
    service
      .moveFolder(nileBay, service.find('Egypt'))
      .subscribe((p) => (same = p))
    expect(same).toEqual('Egypt/Nile Bay')
  })

  it('deletes only empty folders', () => {
    let error: Error
    service
      .deleteFolder(service.find('Egypt/Nile Bay'))
      .subscribe({ error: (e) => (error = e) })
    expect(error.message).toContain("isn't empty")

    let done = false
    service
      .deleteFolder(service.find('Egypt/Nile Bay/Assets/Leases'))
      .subscribe(() => (done = true))
    const req = http.expectOne(`${base}storage_paths/2/`)
    expect(req.request.method).toEqual('DELETE')
    req.flush({})
    expect(done).toBe(true)
  })

  it('moves documents and waits for the background task', () => {
    let done = false
    service
      .moveDocuments([5, 6], service.find('Egypt/Red Sea/Assets'))
      .subscribe(() => (done = true))
    const req = http.expectOne(`${base}documents/bulk_edit/`)
    expect(req.request.body).toEqual(
      expect.objectContaining({
        documents: [5, 6],
        method: 'set_storage_path',
        parameters: { storage_path: 3 },
      })
    )
    // the task can finish before the response arrives
    emitStatus({
      task_id: 'abc',
      operation: 'set_storage_path',
      status: PaperlessTaskStatus.Success,
    })
    expect(done).toBe(false)
    req.flush({ result: 'OK', task_id: 'abc' })
    expect(done).toBe(true)
  })

  it('moves documents to unfiled and reports a failed task', () => {
    let error: Error
    service
      .moveDocuments([5], { path: UNFILED_PATH } as any)
      .subscribe({ error: (e) => (error = e) })
    const req = http.expectOne(`${base}documents/bulk_edit/`)
    expect(req.request.body.parameters).toEqual({ storage_path: null })
    req.flush({ result: 'OK', task_id: 'def' })
    emitStatus({
      task_id: 'other',
      operation: 'set_storage_path',
      status: PaperlessTaskStatus.Failure,
    })
    emitStatus({
      task_id: 'def',
      operation: 'set_storage_path',
      status: PaperlessTaskStatus.Started,
    })
    expect(error).toBeUndefined()
    emitStatus({
      task_id: 'def',
      operation: 'set_storage_path',
      status: PaperlessTaskStatus.Failure,
      error: 'boom',
    })
    expect(error.message).toEqual('boom')
  })

  it('stops waiting for a task after 20 seconds', () => {
    jest.useFakeTimers()
    let done = false
    service
      .moveDocuments([5], service.find('Egypt/Red Sea/Assets'))
      .subscribe(() => (done = true))
    http
      .expectOne(`${base}documents/bulk_edit/`)
      .flush({ result: 'OK', task_id: 'slow' })
    jest.advanceTimersByTime(19000)
    expect(done).toBe(false)
    jest.advanceTimersByTime(1000)
    expect(done).toBe(true)
    jest.useRealTimers()
  })

  it('downloads a folder with its subfolders as a zip of originals', () => {
    let blob: Blob
    service
      .downloadFolder(service.find('Egypt/Nile Bay'))
      .subscribe((b) => (blob = b))
    const list = http.expectOne((r) => r.url === `${base}documents/`)
    expect(list.request.params.get('storage_path__id__in')).toEqual('2,1')
    list.flush({ count: 2, results: [{ id: 7 }, { id: 8 }] })
    const download = http.expectOne(`${base}documents/bulk_download/`)
    expect(download.request.body).toEqual(
      expect.objectContaining({
        documents: [7, 8],
        content: 'originals',
        follow_formatting: true,
      })
    )
    download.flush(new Blob(['zip']))
    expect(blob).toBeTruthy()
  })
})
