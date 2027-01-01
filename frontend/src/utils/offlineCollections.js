import { istDayKey } from './dateFormat.js'
const DB_NAME = 'billsr-offline-db'
const DB_VERSION = 1
const SNAPSHOT_STORE = 'snapshots'
const OUTBOX_STORE = 'outbox'
const ACTIVE_KEY_STORAGE = 'billsr:lastAgentUserKey'
export const OUTBOX_UPDATED_EVENT = 'agent:outbox-updated'

export function getOfflineUserKey(user) {
  if (typeof user === 'string' && user.trim()) return user.trim()
  const key = user?._id || user?.id || user?.userID
  if (key) {
    try {
      window.localStorage.setItem(ACTIVE_KEY_STORAGE, String(key))
    } catch {
      // Ignore storage errors
    }
    return String(key)
  }
  try {
    return window.localStorage.getItem(ACTIVE_KEY_STORAGE) || 'default'
  } catch {
    return 'default'
  }
}

export function generateClientTxId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `offline-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

// An entry keeps its id until it is saved, so tapping again after a server error cannot post it twice.
// It is forgotten after 10 minutes, so a later collection of the same amount is a new one.
const RETRY_ID_MS = 10 * 60 * 1000
const unsaved = new Map()
const entryKey = (p) => JSON.stringify([p.customerId, p.schemeId, p.amount, p.type, p.mode])

export function entryTxId(payload, now = Date.now()) {
  const key = entryKey(payload)
  const held = unsaved.get(key)
  if (held && now - held.at < RETRY_ID_MS) return held.id
  const id = generateClientTxId()
  unsaved.set(key, { id, at: now })
  return id
}

export const entrySaved = (payload) => unsaved.delete(entryKey(payload))

function notifyOutboxChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OUTBOX_UPDATED_EVENT))
  }
}

function openOfflineDb() {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      reject(new Error('IndexedDB unavailable'))
      return
    }
    const req = window.indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
        db.createObjectStore(SNAPSHOT_STORE, { keyPath: 'userKey' })
      }
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        const store = db.createObjectStore(OUTBOX_STORE, { keyPath: 'clientTxId' })
        store.createIndex('byUserKey', 'userKey', { unique: false })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error || new Error('Failed to open offline DB'))
  })
}

async function withStore(storeName, mode, fn) {
  const db = await openOfflineDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode)
    const store = tx.objectStore(storeName)
    let result
    try {
      result = fn(store)
    } catch (err) {
      reject(err)
      return
    }
    tx.oncomplete = () => resolve(result?.result !== undefined ? result.result : result)
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'))
  })
}

export async function saveAgentHomeSnapshot(user, data) {
  if (!data) return
  const userKey = getOfflineUserKey(user || data?.agent?._id || data?.agent?.userID)
  try {
    await withStore(SNAPSHOT_STORE, 'readwrite', (store) =>
      store.put({
        userKey,
        updatedAt: new Date().toISOString(),
        data,
      }),
    )
  } catch {
    // Ignore IndexedDB errors in restricted environments
  }
}

// Removes saved agent data on logout. Unsynced collections (outbox) are kept so they can still sync.
// True only when the server answered that nobody is signed in. A network error is not a sign-out.
export function isSignedOutResult(action) {
  return action.type === 'auth/checkSession/fulfilled' && !action.payload
}

export async function clearAgentSnapshots() {
  try {
    await withStore(SNAPSHOT_STORE, 'readwrite', (store) => store.clear())
  } catch {
    // Ignore IndexedDB errors in restricted environments
  }
}

const monthOf = (date) => istDayKey(date).slice(0, 7)

// A saved copy from an earlier month still holds old balances. Monthly-reset schemes start the new month at 0.
export function resetPastMonthBalances(data, savedAt, now = new Date()) {
  if (!data?.customers || monthOf(savedAt) === monthOf(now)) return data
  return {
    ...data,
    customers: data.customers.map((c) => {
      const enrolledSchemes = c.enrolledSchemes?.map((s) => (s.resetsMonthly ? { ...s, balance: 0 } : s))
      return { ...c, enrolledSchemes, ...(c.enrolledSchemes?.[0]?.resetsMonthly && { balance: 0 }) }
    }),
  }
}

export async function loadAgentHomeSnapshot(user) {
  const userKey = getOfflineUserKey(user)
  try {
    const record = await withStore(SNAPSHOT_STORE, 'readonly', (store) => store.get(userKey))
    if (!record) return null
    return { ...record, data: resetPastMonthBalances(record.data, record.updatedAt) }
  } catch {
    return null
  }
}

export async function enqueueOfflineTransaction(user, payload, meta = {}) {
  const userKey = getOfflineUserKey(user)
  const clientTxId = payload.clientTxId || generateClientTxId()
  const item = {
    clientTxId,
    userKey,
    payload: {
      ...payload,
      clientTxId,
      transactTime: payload.transactTime || new Date().toISOString(),
    },
    meta,
    createdAt: new Date().toISOString(),
    status: 'pending',
    errorMessage: null,
  }
  await withStore(OUTBOX_STORE, 'readwrite', (store) => store.put(item))
  notifyOutboxChanged()
  return item
}

// Throws when the queue cannot be read, for callers that must not mistake that for an empty queue.
export async function readOfflineTransactions(user) {
  const userKey = getOfflineUserKey(user)
  const db = await openOfflineDb()
  const items = await new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX_STORE, 'readonly')
    const index = tx.objectStore(OUTBOX_STORE).index('byUserKey')
    const req = index.getAll(userKey)
    req.onsuccess = () => resolve(req.result || [])
    req.onerror = () => reject(req.error)
  })
  return items.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
}

export async function listOfflineTransactions(user) {
  try {
    return await readOfflineTransactions(user)
  } catch {
    return []
  }
}

// Puts refused entries back in the queue, for when the cause has been fixed.
export async function retryFailedTransactions(user) {
  const failed = (await listOfflineTransactions(user)).filter((i) => i.status === 'failed')
  await Promise.all(failed.map((i) => updateOfflineTransaction(i.clientTxId, { status: 'pending', errorMessage: null })))
}

export async function removeOfflineTransaction(clientTxId) {
  try {
    await withStore(OUTBOX_STORE, 'readwrite', (store) => store.delete(clientTxId))
    notifyOutboxChanged()
  } catch {
    // Ignore
  }
}

async function updateOfflineTransaction(clientTxId, patch) {
  try {
    const db = await openOfflineDb()
    await new Promise((resolve, reject) => {
      const tx = db.transaction(OUTBOX_STORE, 'readwrite')
      const store = tx.objectStore(OUTBOX_STORE)
      const req = store.get(clientTxId)
      req.onsuccess = () => {
        if (req.result) {
          store.put({ ...req.result, ...patch })
        }
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    notifyOutboxChanged()
  } catch {
    // Ignore
  }
}

/**
 * Applies queued pending transactions optimistically onto a cached or live
 * getAgentHome() payload so customer balances and cash-in-hand stay accurate offline.
 */
// One line per refused entry. Discarding deletes the only copy, so the agent must see whose money each one was.
export function describeFailedEntries(items) {
  return items.map(({ payload = {}, meta = {}, createdAt, errorMessage }) => {
    const when = new Date(payload.transactTime || createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
    const who = [meta.customerName || meta.shopName || 'Unknown customer', meta.accountNo && `A/c ${meta.accountNo}`, meta.schemeName].filter(Boolean).join(', ')
    const what = `${payload.type === 'W' ? 'Withdrawal' : 'Deposit'} ₹${Number(payload.amount || 0).toLocaleString('en-IN')} ${payload.mode === 'T' ? 'transfer' : 'cash'}`
    return `${who}\n${what}, ${when}\nReason: ${errorMessage || 'unknown'}`
  }).join('\n\n')
}

// One customer after a saved entry: the scheme gets its new balance. `balance` is the first scheme's.
export function withSchemeBalance(customer, schemeId, balance, deposited = 0) {
  const idOf = (s) => s.schemeId || s._id
  const first = customer.enrolledSchemes?.[0]
  return {
    ...customer,
    ...((!first || idOf(first) === schemeId) && { balance }),
    enrolledSchemes: customer.enrolledSchemes?.map((s) =>
      idOf(s) === schemeId ? { ...s, balance, collectedMonth: (s.collectedMonth ?? 0) + deposited } : s,
    ),
  }
}

export function applyOutboxToAgentHome(data, outboxItems = [], now = new Date()) {
  if (!data || !Array.isArray(outboxItems)) return data
  const pendingItems = outboxItems.filter((item) => item.status === 'pending')
  if (pendingItems.length === 0) return data

  let cashDelta = 0
  let depositDelta = 0
  let withdrawalDelta = 0
  const customerDeltas = new Map()
  const schemeDeltas = new Map()
  const resetting = new Set(
    (data.customers || []).flatMap((c) =>
      (c.enrolledSchemes || []).filter((s) => s.resetsMonthly).map((s) => `${c._id}:${s.schemeId || s._id}`)),
  )
  const thisMonth = monthOf(now)
  // An entry still waiting from an earlier day counts for balances and cash, but not as today's.
  // It stays in the list, marked, so its receipt can still be opened.
  const isToday = (item) => istDayKey(item.payload?.transactTime || item.createdAt) === istDayKey(now)

  for (const item of pendingItems) {
    const { customerId, schemeId, amount, type, mode } = item.payload || {}
    const amt = Number(amount) || 0
    if (!amt) continue
    const signed = type === 'D' ? amt : -amt
    // An entry from an earlier month counts for cash in hand, but not for this month's balance.
    const oldCycle = resetting.has(`${customerId}:${schemeId}`) && monthOf(item.payload.transactTime || item.createdAt) !== thisMonth

    if (!oldCycle) customerDeltas.set(customerId, (customerDeltas.get(customerId) || 0) + signed)
    if (schemeId && !oldCycle) {
      const key = `${customerId}:${schemeId}`
      schemeDeltas.set(key, (schemeDeltas.get(key) || 0) + signed)
    }
    if (type !== 'D' && type !== 'W') continue
    if (mode === 'C') cashDelta += signed
    if (!isToday(item)) continue
    if (type === 'D') depositDelta += amt
    else withdrawalDelta += amt
  }

  const customers = (data.customers || []).map((c) => {
    const cId = String(c._id)
    const cDelta = customerDeltas.get(cId) || 0
    // Not only the customer's total: a deposit and a withdrawal on two schemes can cancel out.
    if (!cDelta && !c.enrolledSchemes?.length) return c
    const enrolledSchemes = (c.enrolledSchemes || []).map((s) => {
      const sId = String(s.schemeId || s._id)
      const sDelta = schemeDeltas.get(`${cId}:${sId}`) || 0
      if (!sDelta) return s
      return {
        ...s,
        balance: Math.max(Number(s.balance || 0) + sDelta, 0),
      }
    })
    // `balance` is the first scheme's balance; only `totalBalance` covers every scheme.
    const main = c.enrolledSchemes?.[0]
    const mainDelta = main ? schemeDeltas.get(`${cId}:${main.schemeId || main._id}`) || 0 : cDelta
    return {
      ...c,
      balance: Math.max(Number(c.balance || 0) + mainDelta, 0),
      totalBalance:
        c.totalBalance != null
          ? Math.max(Number(c.totalBalance) + cDelta, 0)
          : undefined,
      enrolledSchemes,
    }
  })

  const offlineRows = pendingItems.map((item) => ({
    _id: `offline-${item.clientTxId}`,
    receiptNo: `OFFLINE-${item.clientTxId.slice(0, 8).toUpperCase()}`,
    customerId: item.payload.customerId,
    customer: item.meta?.customerName || 'Customer',
    shopName: item.meta?.shopName || '',
    accountNo: item.meta?.accountNo || '',
    scheme: item.meta?.schemeName || '',
    amount: Number(item.payload.amount),
    openingBalance: item.meta?.openingBalance,
    newBalance: item.meta?.newBalance,
    type: item.payload.type,
    mode: item.payload.mode,
    // Not 'P': that code means a cancellation is waiting for the bank.
    statusCode: 'Q',
    status: 'Waiting to upload',
    at: item.payload.transactTime || item.createdAt,
    isOfflinePending: true,
    earlierDay: !isToday(item),
  }))

  const hold = data.cashHold
  const held = Math.max(Number(hold?.held || 0) + cashDelta, 0)
  const limit = Number(hold?.limit || 0)
  const collected = Number(data.today?.collected || 0) + depositDelta
  const payouts = Number(data.today?.payouts || 0) + withdrawalDelta

  return {
    ...data,
    customers,
    todayTransactions: [...offlineRows.reverse(), ...(data.todayTransactions || [])],
    ...(hold && {
      cashHold: { ...hold, held, remaining: Math.max(limit - held, 0), utilization: limit > 0 ? Math.min((held / limit) * 100, 999) : 0 },
    }),
    ...(data.today && { today: { ...data.today, collected, payouts, net: collected - payouts } }),
  }
}

let activeSyncPromise = null

export async function syncOfflineTransactions(user, submitFn) {
  if (activeSyncPromise) return activeSyncPromise
  activeSyncPromise = (async () => {
    const items = await listOfflineTransactions(user)
    const pending = items.filter((item) => item.status === 'pending')
    let syncedCount = 0
    let failedCount = 0

    for (const item of pending) {
      try {
        await submitFn(item.payload)
        await removeOfflineTransaction(item.clientTxId)
        syncedCount += 1
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Sync failed'
        // Network or server trouble: stop and keep the item pending so it is retried later.
        const retryLater = msg === 'Server unreachable' || err?.status === 429 || err?.status >= 500
        if ((typeof navigator !== 'undefined' && !navigator.onLine) || retryLater) {
          const remaining = (await listOfflineTransactions(user)).filter((i) => i.status === 'pending').length
          return { syncedCount, failedCount, remainingCount: remaining, stoppedOffline: true, reason: msg }
        }
        if (err?.status === 401 || err?.status === 403) {
          const remaining = (await listOfflineTransactions(user)).filter((i) => i.status === 'pending').length
          // 403 means the server refused this login, such as a blocked bank; its message says why.
          const blockedMessage = err.status === 403 ? msg : undefined
          return { syncedCount, failedCount, remainingCount: remaining, authRequired: true, blockedMessage }
        }
        await updateOfflineTransaction(item.clientTxId, {
          status: 'failed',
          errorMessage: msg,
        })
        failedCount += 1
      }
    }

    const remaining = (await listOfflineTransactions(user)).filter((i) => i.status === 'pending').length
    return { syncedCount, failedCount, remainingCount: remaining, stoppedOffline: false }
  })()

  try {
    return await activeSyncPromise
  } finally {
    activeSyncPromise = null
  }
}

// Posts a new entry only after the waiting ones: the server refuses an entry older than the latest one.
// While older entries are still waiting it throws, and the new entry is queued behind them.
export async function submitAfterOutbox(user, payload, submitFn) {
  const { remainingCount, authRequired, blockedMessage, reason } = await syncOfflineTransactions(user, submitFn)
  if (remainingCount > 0) {
    if (authRequired) {
      const error = new Error(blockedMessage || 'Please sign in again to upload your saved collections.')
      // 401 means only the sign-in ended, so the caller still saves the new entry.
      throw Object.assign(error, { status: blockedMessage ? 403 : 401 })
    }
    throw Object.assign(new Error('Server unreachable'), { waiting: remainingCount, reason })
  }
  return submitFn(payload)
}
