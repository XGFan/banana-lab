import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
// 编辑器 SDK 的 style.css 也在 :root 上声明一份全局 --joy-* 变量；让它先于 index.css 加载，
// banana 自己的 tokens 后声明，以宿主为准。
import '@xgfan/prompt-editor/style.css'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
