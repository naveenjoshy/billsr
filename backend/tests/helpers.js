// Shared fakes for unit tests: a response object and a chainable database query.
export function createMockRes() {
  const cookies = {}
  const cleared = []
  return {
    statusCode: 200,
    body: null,
    cookies,
    cleared,
    cookie(name, val, opts) { cookies[name] = { val, opts }; return this },
    clearCookie(name, opts) { cleared.push({ name, opts }); return this },
    status(code) { this.statusCode = code; return this },
    json(payload) { this.body = payload; return this },
    end() { return this },
  }
}

// Returns a named object (not `this`) so tests can wrap a method and call the original.
export function chain(result) {
  const q = { sort: () => q, limit: () => q, populate: () => q, select: () => q, session: () => q, lean: async () => result }
  return q
}
