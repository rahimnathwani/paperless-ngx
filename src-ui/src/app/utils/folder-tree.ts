import { StoragePath } from '../data/storage-path'

/**
 * Folders are storage paths whose name is a full folder path, e.g.
 * `Egypt/Nile Bay Holding/Assets/Title deeds`. Each document has at most one
 * storage path, so it lives in exactly one folder (or is "unfiled").
 * Folders that only exist as a prefix of a deeper folder have no storage path
 * of their own until something is put directly inside them.
 */
export const FOLDER_SEPARATOR = '/'

/** Storage path names are limited to 128 characters by the database. */
export const MAX_FOLDER_PATH_LENGTH = 128

/** Characters Windows Explorer refuses in a name, plus the template braces. */
export const INVALID_FOLDER_NAME_CHARACTERS = [
  '\\',
  '/',
  ':',
  '*',
  '?',
  '"',
  '<',
  '>',
  '|',
  '{',
  '}',
]

export interface FolderNode {
  /** Last segment of the path; empty for the root */
  name: string
  /** Full path, empty for the root */
  path: string
  /** The storage path that holds this folder's own files, if any */
  storagePath?: StoragePath
  children: FolderNode[]
  parent?: FolderNode
  /** Documents directly in this folder */
  documentCount: number
  /** Documents in this folder and all of its subfolders */
  totalCount: number
}

export function splitFolderPath(path: string): string[] {
  return (path ?? '')
    .split(FOLDER_SEPARATOR)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
}

export function normalizeFolderPath(path: string): string {
  return splitFolderPath(path).join(FOLDER_SEPARATOR)
}

export function joinFolderPath(parentPath: string, name: string): string {
  return normalizeFolderPath(
    parentPath ? `${parentPath}${FOLDER_SEPARATOR}${name}` : name
  )
}

export function compareFolderNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
}

function newNode(name: string, path: string, parent?: FolderNode): FolderNode {
  return {
    name,
    path,
    parent,
    children: [],
    documentCount: 0,
    totalCount: 0,
  }
}

/**
 * Builds the folder tree from all storage paths the user can see.
 */
export function buildFolderTree(storagePaths: StoragePath[]): FolderNode {
  const root = newNode('', '')
  const byPath = new Map<string, FolderNode>([['', root]])

  for (const storagePath of storagePaths ?? []) {
    const segments = splitFolderPath(storagePath.name)
    if (!segments.length) continue
    let node = root
    for (const segment of segments) {
      const path = joinFolderPath(node.path, segment)
      let child = byPath.get(path.toLocaleLowerCase())
      if (!child) {
        child = newNode(segment, path, node)
        node.children.push(child)
        byPath.set(path.toLocaleLowerCase(), child)
      }
      node = child
    }
    // Two storage paths may differ only in spacing or case: keep the first.
    if (!node.storagePath) {
      node.storagePath = storagePath
      node.documentCount = storagePath.document_count ?? 0
    }
  }

  const finish = (node: FolderNode): number => {
    node.children.sort((a, b) => compareFolderNames(a.name, b.name))
    node.totalCount =
      node.documentCount +
      node.children.reduce((sum, child) => sum + finish(child), 0)
    return node.totalCount
  }
  finish(root)
  return root
}

export function findFolder(root: FolderNode, path: string): FolderNode {
  const segments = splitFolderPath(path)
  let node = root
  for (const segment of segments) {
    node = node?.children.find(
      (child) => compareFolderNames(child.name, segment) === 0
    )
    if (!node) return null
  }
  return node
}

/** The folder and all folders below it, parents before children. */
export function folderAndDescendants(node: FolderNode): FolderNode[] {
  const result: FolderNode[] = [node]
  for (const child of node.children) {
    result.push(...folderAndDescendants(child))
  }
  return result
}

/** Root first, the folder itself last; the root (empty path) is excluded. */
export function folderAncestry(node: FolderNode): FolderNode[] {
  const result: FolderNode[] = []
  let current = node
  while (current && current.path) {
    result.unshift(current)
    current = current.parent
  }
  return result
}

export function isSameOrInside(path: string, folderPath: string): boolean {
  const a = normalizeFolderPath(path).toLocaleLowerCase()
  const b = normalizeFolderPath(folderPath).toLocaleLowerCase()
  return b === '' || a === b || a.startsWith(b + FOLDER_SEPARATOR)
}

/** Replaces the leading `oldPrefix` of `path` with `newPrefix`. */
export function replaceFolderPrefix(
  path: string,
  oldPrefix: string,
  newPrefix: string
): string {
  const segments = splitFolderPath(path)
  const oldSegments = splitFolderPath(oldPrefix)
  return joinFolderPath(
    newPrefix,
    segments.slice(oldSegments.length).join(FOLDER_SEPARATOR)
  )
}

/** The storage path template that files the document under its folder. */
export function storagePathTemplate(folderPath: string): string {
  return `${normalizeFolderPath(folderPath)}${FOLDER_SEPARATOR}{{ title }}`
}

/** The storage path that represents the folder nearest to `node`. */
export function nearestStoragePath(node: FolderNode): StoragePath {
  let current = node
  while (current) {
    if (current.storagePath) return current.storagePath
    current = current.parent
  }
  return null
}

/**
 * Checks a new folder name the way Explorer would. Returns an error message,
 * or null when the name is fine.
 */
export function folderNameError(
  name: string,
  parent: FolderNode,
  renaming?: FolderNode
): string {
  const trimmed = (name ?? '').trim()
  if (!trimmed.length) {
    return $localize`Please enter a folder name.`
  }
  if (INVALID_FOLDER_NAME_CHARACTERS.some((c) => trimmed.includes(c))) {
    return $localize`A folder name can't contain any of these characters: ${INVALID_FOLDER_NAME_CHARACTERS.join(' ')}`
  }
  if (/^\.+$/.test(trimmed)) {
    return $localize`A folder name can't be only dots.`
  }
  const clash = parent?.children.find(
    (child) =>
      child !== renaming && compareFolderNames(child.name, trimmed) === 0
  )
  if (clash) {
    return $localize`There is already a folder named "${clash.name}" here.`
  }
  const newPath = joinFolderPath(parent?.path ?? '', trimmed)
  const deepest = renaming
    ? Math.max(
        ...folderAndDescendants(renaming).map(
          (n) => replaceFolderPrefix(n.path, renaming.path, newPath).length
        )
      )
    : newPath.length
  if (deepest > MAX_FOLDER_PATH_LENGTH) {
    return $localize`The folder path would be longer than ${MAX_FOLDER_PATH_LENGTH} characters. Please choose a shorter name.`
  }
  return null
}
