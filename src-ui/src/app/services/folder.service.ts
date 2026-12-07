import { Injectable, inject, signal } from '@angular/core'
import {
  Observable,
  ReplaySubject,
  concat,
  forkJoin,
  of,
  race,
  throwError,
  timer,
} from 'rxjs'
import {
  filter,
  finalize,
  first,
  last,
  map,
  switchMap,
  tap,
} from 'rxjs/operators'
import {
  BulkOperationResponse,
  BulkOperationStatus,
} from '../data/bulk-operation'
import { Document } from '../data/document'
import { MATCH_NONE } from '../data/matching-model'
import {
  ObjectWithPermissions,
  PermissionsObject,
} from '../data/object-with-permissions'
import { PaperlessTaskStatus } from '../data/paperless-task'
import { Results } from '../data/results'
import { StoragePath } from '../data/storage-path'
import {
  FolderNode,
  buildFolderTree,
  findFolder,
  folderAndDescendants,
  folderNameError,
  isSameOrInside,
  joinFolderPath,
  nearestStoragePath,
  replaceFolderPrefix,
  storagePathTemplate,
} from '../utils/folder-tree'
import { DocumentService } from './rest/document.service'
import { StoragePathService } from './rest/storage-path.service'
import { WebsocketStatusService } from './websocket-status.service'

/** Fields the folder browser shows for each document */
export const FOLDER_DOCUMENT_FIELDS = [
  'id',
  'title',
  'created',
  'added',
  'modified',
  'document_type',
  'correspondent',
  'tags',
  'page_count',
  'mime_type',
  'storage_path',
  'original_file_name',
]

/** Path used in the browser for documents that are not in any folder */
export const UNFILED_PATH = '\u0000unfiled'

/**
 * Treats storage paths as folders: a storage path's name is its full folder
 * path and its template files documents under that path, so a document is in
 * exactly one folder and moving it moves the file on disk too.
 */
@Injectable({
  providedIn: 'root',
})
export class FolderService {
  private readonly storagePathService = inject(StoragePathService)
  private readonly documentService = inject(DocumentService)
  private readonly websocketStatusService = inject(WebsocketStatusService)

  readonly tree = signal<FolderNode>(buildFolderTree([]))
  readonly loading = signal<boolean>(false)

  /** Loads all storage paths the user can see and rebuilds the tree. */
  reload(): Observable<FolderNode> {
    this.loading.set(true)
    return this.storagePathService
      .list(1, 100000, 'name', false, { full_perms: true })
      .pipe(
        map((results: Results<StoragePath>) =>
          buildFolderTree(results.results)
        ),
        tap((tree) => {
          this.tree.set(tree)
          this.loading.set(false)
        })
      )
  }

  find(path: string): FolderNode {
    return findFolder(this.tree(), path)
  }

  /** Query parameters for documents directly in a folder */
  directParams(node: FolderNode): { [key: string]: any } {
    if (node?.path === UNFILED_PATH) return { storage_path__isnull: 1 }
    return { storage_path__id: node?.storagePath?.id ?? -1 }
  }

  /** Query parameters for documents in a folder or any folder below it */
  subtreeParams(node: FolderNode): { [key: string]: any } {
    if (node?.path === UNFILED_PATH) return { storage_path__isnull: 1 }
    if (!node?.path) return {}
    const ids = folderAndDescendants(node)
      .filter((n) => n.storagePath)
      .map((n) => n.storagePath.id)
    return { storage_path__id__in: ids.length ? ids.join(',') : '-1' }
  }

  listDocuments(
    params: { [key: string]: any },
    titleContent?: string
  ): Observable<Document[]> {
    const extra: { [key: string]: any } = {
      ...params,
      fields: FOLDER_DOCUMENT_FIELDS.join(','),
    }
    if (titleContent) extra.title_content = titleContent
    return this.documentService
      .list(1, 100000, 'title', false, extra)
      .pipe(map((results) => results.results))
  }

  /**
   * New storage paths copy the owner and permissions of the nearest folder
   * above them, the way new folders inherit permissions in Windows.
   */
  private newStoragePath(path: string, near: FolderNode): StoragePath {
    const storagePath: StoragePath &
      ObjectWithPermissions & { set_permissions?: PermissionsObject } = {
      name: path,
      path: storagePathTemplate(path),
      match: '',
      matching_algorithm: MATCH_NONE,
      is_insensitive: true,
    }
    const inheritFrom = nearestStoragePath(near) as StoragePath &
      ObjectWithPermissions
    if (inheritFrom?.permissions) {
      storagePath.owner = inheritFrom.owner
      storagePath.set_permissions = inheritFrom.permissions
    }
    return storagePath
  }

  private changed() {
    this.storagePathService.clearCache()
  }

  createFolder(parent: FolderNode, name: string): Observable<string> {
    const error = folderNameError(name, parent)
    if (error) return throwError(() => new Error(error))
    const path = joinFolderPath(parent.path, name)
    return this.storagePathService
      .create(this.newStoragePath(path, parent))
      .pipe(
        tap(() => this.changed()),
        map(() => path)
      )
  }

  /** The id of the folder's own storage path, creating it if needed. */
  ensureStoragePath(node: FolderNode): Observable<number> {
    if (node.storagePath) return of(node.storagePath.id)
    return this.storagePathService
      .create(this.newStoragePath(node.path, node))
      .pipe(
        tap((created) => {
          node.storagePath = created
          this.changed()
        }),
        map((created) => created.id)
      )
  }

  /**
   * Renames a folder: every storage path at or below it gets the new name
   * and template, and Paperless moves the files on disk.
   */
  renameFolder(node: FolderNode, newName: string): Observable<string> {
    const error = folderNameError(newName, node.parent, node)
    if (error) return throwError(() => new Error(error))
    return this.relocate(node, joinFolderPath(node.parent?.path ?? '', newName))
  }

  /** Moves a folder, with everything in it, into another folder. */
  moveFolder(node: FolderNode, newParent: FolderNode): Observable<string> {
    if (newParent.path === UNFILED_PATH || !node.path) {
      return throwError(
        () => new Error($localize`Folders can't be moved there.`)
      )
    }
    if (isSameOrInside(newParent.path, node.path)) {
      return throwError(
        () =>
          new Error(
            $localize`The destination folder is a subfolder of the source folder.`
          )
      )
    }
    if (node.parent === newParent) return of(node.path)
    const error = folderNameError(node.name, newParent)
    if (error) return throwError(() => new Error(error))
    return this.relocate(node, joinFolderPath(newParent.path, node.name))
  }

  private relocate(node: FolderNode, newPath: string): Observable<string> {
    if (newPath === node.path) return of(newPath)
    const updates = folderAndDescendants(node)
      .filter((n) => n.storagePath)
      .map((n) => {
        const renamed = replaceFolderPrefix(n.path, node.path, newPath)
        return this.storagePathService.patch({
          id: n.storagePath.id,
          name: renamed,
          path: storagePathTemplate(renamed),
        })
      })
    if (!updates.length) return of(newPath)
    return concat(...updates).pipe(
      last(),
      tap(() => this.changed()),
      map(() => newPath)
    )
  }

  /** Deletes an empty folder and the empty folders inside it. */
  deleteFolder(node: FolderNode): Observable<void> {
    if (node.totalCount > 0) {
      return throwError(
        () =>
          new Error(
            $localize`"${node.name}" isn't empty. Move or delete the files inside it first.`
          )
      )
    }
    const deletes = folderAndDescendants(node)
      .filter((n) => n.storagePath)
      .map((n) => this.storagePathService.delete(n.storagePath))
    if (!deletes.length) return of(undefined)
    return forkJoin(deletes).pipe(
      tap(() => this.changed()),
      map(() => undefined)
    )
  }

  /**
   * Moves documents into a folder. Emits once Paperless has finished the
   * move (bulk edits run as a background task).
   */
  moveDocuments(documentIds: number[], target: FolderNode): Observable<void> {
    // Listen before sending: the task can finish before the response arrives.
    const statuses = new ReplaySubject<BulkOperationStatus>(100)
    const listener = this.websocketStatusService
      .onBulkOperationStatus()
      .subscribe(statuses)
    const storagePathId: Observable<number> =
      target.path === UNFILED_PATH ? of(null) : this.ensureStoragePath(target)
    return storagePathId.pipe(
      switchMap((id) =>
        this.documentService.bulkEdit(
          { documents: documentIds },
          'set_storage_path',
          { storage_path: id }
        )
      ),
      switchMap(({ task_id }: BulkOperationResponse) =>
        this.waitForTask(statuses, task_id)
      ),
      finalize(() => listener.unsubscribe())
    )
  }

  /** Waits for the task's final status; gives up waiting after 20 seconds. */
  private waitForTask(
    statuses: Observable<BulkOperationStatus>,
    taskId: string
  ): Observable<void> {
    const done = statuses.pipe(
      filter((status) => status.task_id === taskId),
      filter((status) =>
        [
          PaperlessTaskStatus.Success,
          PaperlessTaskStatus.Failure,
          PaperlessTaskStatus.Revoked,
        ].includes(status.status)
      ),
      first(),
      switchMap((status) =>
        status.status === PaperlessTaskStatus.Success
          ? of(undefined)
          : throwError(
              () => new Error(status.error ?? $localize`The move failed.`)
            )
      )
    )
    return race(done, timer(20000).pipe(map(() => undefined)))
  }

  /** Downloads every file in the folder and its subfolders as one zip. */
  downloadFolder(node: FolderNode): Observable<Blob> {
    return this.listDocuments(this.subtreeParams(node)).pipe(
      switchMap((documents) =>
        this.documentService.bulkDownload(
          { documents: documents.map((d) => d.id) },
          'originals',
          true
        )
      ),
      map((blob) => blob as Blob)
    )
  }
}
