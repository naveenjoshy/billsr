// What the Transact page lists as still to collect. Only customers who can transact keep a route open.
// The selected route is used while someone on it is unpaid, then the next such route, wrapping round.
// With no open route, every unpaid customer is listed, so nobody left off a route is called collected.
export function collectionList(routes, customers, paidIds, selectedId, canTransact) {
  const byId = new Map(customers.map((c) => [String(c._id), c]))
  const unpaidOn = (route) => route.customerIds.map((id) => byId.get(String(id))).filter((c) => c && !paidIds.has(String(c._id)))
  const isOpen = (route) => unpaidOn(route).some(canTransact)
  const from = Math.max(0, routes.findIndex((r) => r._id === selectedId))
  const route = [...routes.slice(from), ...routes.slice(0, from)].find(isOpen) || null
  const pending = route
    ? unpaidOn(route)
    : customers
      .filter((c) => canTransact(c) && !paidIds.has(String(c._id)))
      .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
  return { openRoutes: routes.filter(isOpen), route, pending }
}
