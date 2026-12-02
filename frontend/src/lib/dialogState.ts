// Pure UI helper for checking whether any modal dialog is actually visible.
// Hidden pre-mounted dialog elements (display:none on self or ancestor,
// visibility:hidden/collapse, [hidden], [inert], aria-hidden="true",
// data-state="closed") must not block global shortcuts or menu focus return.

export interface DialogLikeElement {
  getAttribute(name: string): string | null
  closest?(selector: string): unknown
  parentElement?: DialogLikeElement | null
}

export interface ComputedVisibility {
  display: string
  visibility: string
}

export function isDialogElementVisible(
  el: DialogLikeElement,
  getStyle: (node: DialogLikeElement) => ComputedVisibility,
): boolean {
  if (el.getAttribute('data-state') === 'closed') return false
  const selfStyle = getStyle(el)
  if (selfStyle.visibility === 'hidden' || selfStyle.visibility === 'collapse') return false

  let cur: DialogLikeElement | null = el
  while (cur) {
    if (
      cur.getAttribute('hidden') !== null
      || cur.getAttribute('inert') !== null
      || cur.getAttribute('aria-hidden') === 'true'
    ) {
      return false
    }
    const style = cur === el ? selfStyle : getStyle(cur)
    if (style.display === 'none') return false
    cur = cur.parentElement ?? null
  }

  if (!el.parentElement && el.closest?.('[hidden], [inert], [aria-hidden="true"]')) return false
  return true
}

export function hasVisibleDialog(
  root: Pick<Document, 'querySelectorAll'> = document,
  getStyle: (node: DialogLikeElement) => ComputedVisibility = (node) => window.getComputedStyle(node as Element),
): boolean {
  const nodes = root.querySelectorAll('[role="dialog"], [role="alertdialog"]')
  for (let i = 0; i < nodes.length; i++) {
    if (isDialogElementVisible(nodes[i], getStyle)) return true
  }
  return false
}
