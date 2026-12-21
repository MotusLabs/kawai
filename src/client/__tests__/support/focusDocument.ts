// A focus document for react-test-renderer, faithful where a focus assertion
// depends on it (today-promotion-reminder W2). The renderer stands a mock node
// in for each element a component holds a ref to (`createNodeMock`). A node's
// `focus()` does nothing on a disabled control, and nothing again on the node
// already focused: a browser fires no event for either. `document.activeElement`
// is the last node focused that a mounted element's ref still holds, so an
// element that leaves the tree takes the focus back to the body. Liveness is
// read from the mounted trees by `settle`: call it after every act() that may
// have re-rendered or unmounted. The nodes also answer the plan pane's scroll
// helper (`scrollWithinContainer`): each sits below the fold of a 400 px pane,
// so a scroll is recorded per node.
import type TestRenderer from 'react-test-renderer'

export interface FocusNode {
  /** The element's id, else its data-testid, else its tag. */
  name: string
  /** The element's `disabled` prop, as last read from the tree. */
  disabled: boolean
  /** Whether a mounted element's ref still holds the node. */
  isConnected: boolean
  focus(options?: { preventScroll?: boolean }): void
  closest(selector: string): unknown
  getBoundingClientRect(): { top: number; height: number }
}

/** The document body: the element in focus whenever no mounted element is. */
export const body: FocusNode = {
  name: 'body', disabled: false, isConnected: true, focus() {}, closest: () => null, getBoundingClientRect: () => ({ top: 0, height: 0 }),
}

/** The mock node an element's ref holds. `props.ref` is a getter that answers `undefined` and `instance` mints a node per read, so the route is the test instance's fiber (`_fiber`, private to react-test-renderer 18.3). */
export function heldNode(element: TestRenderer.ReactTestInstance): unknown {
  return (element as unknown as { _fiber: { ref: { current?: unknown } | null } })._fiber.ref?.current
}

export function createFocusDocument() {
  const nodes = new Set<FocusNode>()
  /** Every change of focus, by node name. */
  const focused: string[] = []
  /** The nodes scrolled within the pane, in order. */
  const scrolled: string[] = []
  let active: FocusNode = body
  let measured = ''
  const pane = {
    clientHeight: 400, clientTop: 0, scrollTop: 0, scrollHeight: 2000,
    getBoundingClientRect: () => ({ top: 0 }),
    scrollTo: ({ top }: { top: number }) => { pane.scrollTop = top; scrolled.push(measured) },
  }
  const createNodeMock = (element: { type: unknown; props: Record<string, unknown> }) => {
    const node: FocusNode = {
      name: String(element.props.id ?? element.props['data-testid'] ?? element.type),
      disabled: element.props.disabled === true, isConnected: true,
      focus() {
        if (node.disabled || active === node) return
        active = node
        focused.push(node.name)
      },
      closest: (selector: string) => (selector === '[data-plan-scroll-container]' ? pane : null),
      getBoundingClientRect: () => { measured = node.name; return { top: 900, height: 24 } },
    }
    nodes.add(node)
    return node
  }
  /**
   * After an act(): which nodes the mounted elements' refs still hold. A node
   * held by none has left the tree.
   */
  const settle = (renderers: ReadonlyArray<TestRenderer.ReactTestRenderer>) => {
    const held = new Set<FocusNode>()
    for (const renderer of renderers) {
      for (const element of renderer.root.findAll(instance => typeof instance.type === 'string')) {
        const node = heldNode(element)
        if (typeof node !== 'object' || node === null || !nodes.has(node as FocusNode)) continue
        held.add(node as FocusNode)
        ;(node as FocusNode).disabled = element.props.disabled === true
      }
    }
    for (const node of nodes) node.isConnected = held.has(node)
    if (!held.has(active)) active = body
  }
  const saved = globalThis.document
  const document = { body, get activeElement() { return active } } as unknown as Document
  return {
    /** The document `install` puts on `globalThis`, for a test that reads `document.activeElement` itself. */
    document,
    /** The element in focus: a node a mounted element's ref holds, else `body`. */
    get activeElement() { return active },
    /** The body: in focus whenever no mounted element is. */
    body,
    focused,
    scrolled,
    createNodeMock,
    settle,
    /** The mounted host elements of `renderer` whose ref holds `node`. */
    holders: (renderer: TestRenderer.ReactTestRenderer, node: FocusNode) =>
      renderer.root.findAll(instance => typeof instance.type === 'string' && heldNode(instance) === node),
    install: () => { globalThis.document = document },
    restore: () => { globalThis.document = saved },
  }
}
