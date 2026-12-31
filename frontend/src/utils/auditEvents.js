const unseen = (shown, incoming) => incoming.filter((e) => !shown.some((s) => s.id === e.id))

// A page refresh puts its new events on top and keeps everything already shown.
export const addNewerEvents = (shown, incoming) => {
  const fresh = unseen(shown, incoming)
  return fresh.length ? [...fresh, ...shown] : shown
}

// "Load older" adds its page underneath.
export const addOlderEvents = (shown, incoming) => [...shown, ...unseen(shown, incoming)]
