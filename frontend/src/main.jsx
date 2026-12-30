import { StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { Provider } from 'react-redux'
import './index.css'
import Root from './Root.jsx'
import { store } from './store'
import { ThemeProvider } from './context/ThemeContext'
import { ToastProvider } from './context/ToastContext'
import { Loader } from './components/Loader'
import { installEnglishOnly } from './utils/englishOnly'

installEnglishOnly()

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Provider store={store}>
      <ThemeProvider>
        <ToastProvider>
          <Suspense fallback={<Loader />}>
            <Root />
          </Suspense>
        </ToastProvider>
      </ThemeProvider>
    </Provider>
  </StrictMode>,
)
