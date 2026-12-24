/** Minimal DOM stand-in for the built-in management dashboard; never parses HTML. */
type Listener = (event: { preventDefault(): void; readonly key?: string }) => void;

export class FakeNode {
  readonly tag: string;
  readonly namespace: string | undefined;
  textContent: string | null = null;
  value = '';
  disabled = false;
  type = '';
  attributes: Record<string, string> = {};
  children: (FakeNode | string)[] = [];
  listeners: Record<string, Listener[]> = {};
  focused = false;
  className = '';
  readonly classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  constructor(tag: string, namespace?: string) {
    this.tag = tag;
    this.namespace = namespace;
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  removeAttribute(name: string) {
    delete this.attributes[name];
  }
  append(...nodes: (FakeNode | string)[]) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: FakeNode[]) {
    this.children = nodes;
  }
  addEventListener(type: string, listener: Listener) {
    this.listeners[type] = [...(this.listeners[type] ?? []), listener];
  }
  appendChild(node: FakeNode) {
    this.children.push(node);
    return node;
  }
  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }
  remove() {}
  click() {
    this.fire('click');
  }
  focus() {
    this.focused = true;
  }
  fire(type: string, event: Record<string, unknown> = {}) {
    for (const listener of this.listeners[type] ?? []) listener({ preventDefault() {}, ...event });
  }
}

export function all(root: FakeNode): FakeNode[] {
  return [root, ...root.children.flatMap((child) => (typeof child === 'string' ? [] : all(child)))];
}
