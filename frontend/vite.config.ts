import {defineConfig} from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: '/index-lab/',
  plugins: [react()],
  server: {
    proxy: {
      '^/index-lab/(api/|oauth2/|login/|logout)': 'http://localhost:8080'
    }
  }
})
