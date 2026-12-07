import { StoragePath } from '../data/storage-path'
import {
  buildFolderTree,
  findFolder,
  folderAncestry,
  folderAndDescendants,
  folderNameError,
  isSameOrInside,
  joinFolderPath,
  MAX_FOLDER_PATH_LENGTH,
  nearestStoragePath,
  normalizeFolderPath,
  replaceFolderPrefix,
  storagePathTemplate,
} from './folder-tree'

const storagePaths: StoragePath[] = [
  {
    id: 1,
    name: 'Egypt/Nile Bay Holding/Assets/Title deeds',
    document_count: 3,
  },
  { id: 2, name: 'Egypt/Nile Bay Holding/Assets/Leases', document_count: 2 },
  {
    id: 3,
    name: 'Egypt/Nile Bay Holding/Articles and By-laws',
    document_count: 1,
  },
  {
    id: 4,
    name: 'Egypt/Red Sea Marinas/Assets/Title deeds',
    document_count: 4,
  },
  { id: 5, name: 'Egypt', document_count: 1 },
  { id: 6, name: ' Oman / Sifah Bay ', document_count: 0 },
  { id: 7, name: 'egypt/nile bay holding/assets/leases', document_count: 9 },
]

describe('folder-tree', () => {
  it('normalizes and joins paths', () => {
    expect(normalizeFolderPath(' a / b //c/ ')).toEqual('a/b/c')
    expect(joinFolderPath('', 'x')).toEqual('x')
    expect(joinFolderPath('a/b', ' c ')).toEqual('a/b/c')
  })

  it('builds a sorted tree with intermediate folders and counts', () => {
    const root = buildFolderTree(storagePaths)
    expect(root.children.map((c) => c.name)).toEqual(['Egypt', 'Oman'])
    const egypt = root.children[0]
    expect(egypt.storagePath.id).toEqual(5)
    expect(egypt.children.map((c) => c.name)).toEqual([
      'Nile Bay Holding',
      'Red Sea Marinas',
    ])
    const nileBay = egypt.children[0]
    expect(nileBay.storagePath).toBeUndefined()
    expect(nileBay.children.map((c) => c.name)).toEqual([
      'Articles and By-laws',
      'Assets',
    ])
    // same folder name under two companies is two folders
    expect(
      findFolder(root, 'Egypt/Red Sea Marinas/Assets/Title deeds').storagePath
        .id
    ).toEqual(4)
    expect(
      findFolder(root, 'Egypt/Nile Bay Holding/Assets/Title deeds').storagePath
        .id
    ).toEqual(1)
    // a duplicate differing only in case keeps the first storage path
    expect(
      findFolder(root, 'Egypt/Nile Bay Holding/Assets/Leases').storagePath.id
    ).toEqual(2)
    expect(nileBay.totalCount).toEqual(6)
    expect(egypt.totalCount).toEqual(11)
    expect(root.totalCount).toEqual(11)
    expect(findFolder(root, 'Oman/Sifah Bay').storagePath.id).toEqual(6)
  })

  it('sorts numerically and ignores case', () => {
    const root = buildFolderTree([
      { id: 1, name: 'Plot 10' },
      { id: 2, name: 'plot 2' },
      { id: 3, name: 'Plot 1' },
    ])
    expect(root.children.map((c) => c.name)).toEqual([
      'Plot 1',
      'plot 2',
      'Plot 10',
    ])
  })

  it('finds folders case-insensitively and returns null when missing', () => {
    const root = buildFolderTree(storagePaths)
    expect(findFolder(root, 'egypt/NILE BAY HOLDING').name).toEqual(
      'Nile Bay Holding'
    )
    expect(findFolder(root, '')).toBe(root)
    expect(findFolder(root, 'Egypt/Nowhere')).toBeNull()
    expect(findFolder(root, 'Egypt/Nowhere/Deeper')).toBeNull()
  })

  it('lists descendants and ancestry', () => {
    const root = buildFolderTree(storagePaths)
    const nileBay = findFolder(root, 'Egypt/Nile Bay Holding')
    expect(folderAndDescendants(nileBay).map((n) => n.path)).toEqual([
      'Egypt/Nile Bay Holding',
      'Egypt/Nile Bay Holding/Articles and By-laws',
      'Egypt/Nile Bay Holding/Assets',
      'Egypt/Nile Bay Holding/Assets/Leases',
      'Egypt/Nile Bay Holding/Assets/Title deeds',
    ])
    const deeds = findFolder(root, 'Egypt/Nile Bay Holding/Assets/Title deeds')
    expect(folderAncestry(deeds).map((n) => n.name)).toEqual([
      'Egypt',
      'Nile Bay Holding',
      'Assets',
      'Title deeds',
    ])
    expect(
      nearestStoragePath(findFolder(root, 'Egypt/Nile Bay Holding/Assets')).id
    ).toEqual(5)
    expect(nearestStoragePath(findFolder(root, 'Oman'))).toBeNull()
  })

  it('checks containment and replaces prefixes', () => {
    expect(isSameOrInside('a/b/c', 'a/b')).toBe(true)
    expect(isSameOrInside('a/b', 'a/b')).toBe(true)
    expect(isSameOrInside('a/bc', 'a/b')).toBe(false)
    expect(isSameOrInside('anything', '')).toBe(true)
    expect(replaceFolderPrefix('a/b/c/d', 'a/b', 'x/y z')).toEqual('x/y z/c/d')
    expect(replaceFolderPrefix('a/b', 'a/b', 'a/q')).toEqual('a/q')
  })

  it('builds the storage path template', () => {
    expect(storagePathTemplate(' Egypt / Assets ')).toEqual(
      'Egypt/Assets/{{ title }}'
    )
  })

  it('validates folder names like Explorer does', () => {
    const root = buildFolderTree(storagePaths)
    const assets = findFolder(root, 'Egypt/Nile Bay Holding/Assets')
    expect(folderNameError('', assets)).toContain('enter a folder name')
    expect(folderNameError('   ', assets)).toContain('enter a folder name')
    expect(folderNameError('a/b', assets)).toContain("can't contain")
    expect(folderNameError('what?', assets)).toContain("can't contain")
    expect(folderNameError('{{ x }}', assets)).toContain("can't contain")
    expect(folderNameError('..', assets)).toContain('dots')
    // company names such as "Nile Bay Holding S.A.E." end with a dot
    expect(folderNameError('Nile Bay Holding S.A.E.', assets)).toBeNull()
    expect(folderNameError('title DEEDS', assets)).toContain(
      'already a folder named "Title deeds"'
    )
    expect(folderNameError('Mortgages', assets)).toBeNull()
    // renaming a folder to its own name (or a case change) is fine
    const deeds = findFolder(root, 'Egypt/Nile Bay Holding/Assets/Title deeds')
    expect(folderNameError('Title Deeds', assets, deeds)).toBeNull()
    expect(
      folderNameError('x'.repeat(MAX_FOLDER_PATH_LENGTH), assets)
    ).toContain('longer than')
    // renaming checks the longest path below the folder
    const nileBay = findFolder(root, 'Egypt/Nile Bay Holding')
    const egypt = findFolder(root, 'Egypt')
    expect(
      folderNameError('y'.repeat(MAX_FOLDER_PATH_LENGTH - 20), egypt, nileBay)
    ).toContain('longer than')
  })
})
