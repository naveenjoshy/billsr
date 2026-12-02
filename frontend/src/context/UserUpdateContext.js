import { createContext } from 'react'

// App owns the signed-in user; the shared UserMenu calls this after a profile edit.
export const UserUpdateContext = createContext(() => {})
