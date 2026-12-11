import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        // 函数式 manualChunks：把 react 本体、lucide 图标真正拆成独立长期缓存包。
        // 之前用对象式 'vendor-react': ['react','react-dom'] 没生效（react 被并进主包），
        // 这里按模块路径匹配，确保 react/react-dom 落到 vendor-react 里。
        manualChunks(id) {
          if (!id.includes('node_modules')) return
          if (id.includes('react-dom') || id.includes('/react/') || id.includes('scheduler')) {
            return 'vendor-react'
          }
          if (id.includes('lucide-react')) {
            return 'vendor-icons'
          }
          return 'vendor-lib'
        },
        chunkFileNames: 'assets/[name]-[hash].js',
        entryFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash].[ext]',
      }
    }
  }
})
