/** A route of the host without its trailing slash: '/' becomes '', so that
 *  `${trimRoute(route)}/x` never starts with `//`, which a browser reads as
 *  another host. */
export function trimRoute(route: string): string {
  return route.replace(/\/+$/, '')
}
