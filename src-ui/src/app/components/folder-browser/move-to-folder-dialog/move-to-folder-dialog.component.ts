import { NgTemplateOutlet } from '@angular/common'
import { Component, EventEmitter, Output, inject, signal } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import {
  FolderNode,
  findFolder,
  isSameOrInside,
} from 'src/app/utils/folder-tree'
import { BootstrapIconComponent } from '../../common/bootstrap-icon/bootstrap-icon.component'

/** Lets the user pick a destination folder, like Explorer's "Move to". */
@Component({
  selector: 'pngx-move-to-folder-dialog',
  templateUrl: './move-to-folder-dialog.component.html',
  styleUrls: ['./move-to-folder-dialog.component.scss'],
  imports: [BootstrapIconComponent, NgTemplateOutlet],
})
export class MoveToFolderDialogComponent {
  activeModal = inject(NgbActiveModal)

  @Output() confirmed = new EventEmitter<FolderNode>()

  root: FolderNode
  /** Offered when only documents are moved */
  unfiled: FolderNode = null
  itemCount = 1
  /** Folders being moved: they can't be moved into themselves */
  disabledPaths: string[] = []

  readonly selected = signal<FolderNode>(null)
  readonly expanded = signal<Set<string>>(new Set())

  set initialPath(path: string) {
    const node = path ? findFolder(this.root, path) : null
    const expanded = new Set<string>()
    let current = node
    while (current?.path) {
      expanded.add(current.path.toLocaleLowerCase())
      current = current.parent
    }
    this.expanded.set(expanded)
    if (node && !this.isDisabled(node)) this.selected.set(node)
  }

  isDisabled(node: FolderNode): boolean {
    if (!node.path) return true
    return this.disabledPaths.some((path) => isSameOrInside(node.path, path))
  }

  isExpanded(node: FolderNode): boolean {
    return this.expanded().has(node.path.toLocaleLowerCase())
  }

  toggle(node: FolderNode, event: Event) {
    event.stopPropagation()
    const expanded = new Set(this.expanded())
    const key = node.path.toLocaleLowerCase()
    if (expanded.has(key)) expanded.delete(key)
    else expanded.add(key)
    this.expanded.set(expanded)
  }

  select(node: FolderNode) {
    if (!this.isDisabled(node)) this.selected.set(node)
  }

  confirm() {
    if (this.selected()) this.confirmed.emit(this.selected())
  }
}
