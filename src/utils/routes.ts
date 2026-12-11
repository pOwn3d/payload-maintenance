/** A route of the host without its trailing slash: '/' becomes '', so that
 *  `${trimRoute(route)}/x` never starts with `//`, which a browser reads as
 *  another host. */
export function trimRoute(route: string): string {
  // A loop, not a regular expression: `/\/+$/` backtracks on long runs of slashes.
  let end = route.length
  while (end > 0 && route[end - 1] === '/') end--
  return route.slice(0, end)
}
