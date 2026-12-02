import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import { getCurrentUser } from '../services/authService'

const HOME_ROLES = ['Superadmin', 'Bank', 'Agent']

export const checkSession = createAsyncThunk('auth/checkSession', async () => {
  return getCurrentUser()
})

const authSlice = createSlice({
  name: 'auth',
  initialState: {
    currentUser: null,
    isCheckingSession: true,
    accessMessage: '',
  },
  reducers: {
    setCurrentUser: (state, action) => {
      state.currentUser = action.payload
    },
    setAccessMessage: (state, action) => {
      state.accessMessage = action.payload
    },
    loggedOut: (state) => {
      state.currentUser = null
      state.accessMessage = ''
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(checkSession.pending, (state) => {
        state.isCheckingSession = true
      })
      .addCase(checkSession.fulfilled, (state, action) => {
        const user = action.payload
        state.currentUser = user
        state.isCheckingSession = false
        if (user && !HOME_ROLES.includes(user.role)) {
          state.accessMessage = 'This account role cannot sign in here.'
        }
      })
      .addCase(checkSession.rejected, (state, action) => {
        state.isCheckingSession = false
        state.accessMessage =
          action.error?.message || 'Unable to verify the current session. Please sign in.'
      })
  },
})

export const { setCurrentUser, setAccessMessage, loggedOut } = authSlice.actions
export default authSlice.reducer
