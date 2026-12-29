import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";

/**
 * Test helper: resolves the async server components in an element tree so a page that streams through
 * `<Suspense>` can be rendered by the client test renderer. `Suspense` keeps its `fallback` untouched.
 */
export async function resolveServerTree(node: ReactNode): Promise<ReactNode> {
  if (!isValidElement(node)) return node;
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (typeof element.type === "function" && element.type.constructor.name === "AsyncFunction") {
    const render = element.type as (props: unknown) => Promise<ReactNode>;
    return resolveServerTree(await render(element.props));
  }
  if (element.props.children === undefined) return element;
  const children = await Promise.all(Children.toArray(element.props.children).map(resolveServerTree));
  return cloneElement(element, undefined, ...children);
}
