import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin'

const appRoot = resolve(__dirname)
const excalidrawRoot = resolve(__dirname, '../excalidraw-master')

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'electron/main.ts')
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'electron/preload.ts')
        }
      }
    }
  },
  renderer: {
    root: '.',
    esbuild: {
      target: 'es2020'
    },
    optimizeDeps: {
      exclude: [
        '@excalidraw/excalidraw',
        '@excalidraw/common',
        '@excalidraw/element',
        '@excalidraw/math',
        '@excalidraw/utils'
      ],
      esbuildOptions: {
        target: 'es2020'
      }
    },
    build: {
      target: 'es2020',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'index.html')
        }
      }
    },
    resolve: {
      alias: [
        { find: '@', replacement: resolve(__dirname, 'src') },
        {
          find: /^@excalidraw\/excalidraw$/,
          replacement: resolve(excalidrawRoot, 'packages/excalidraw/index.tsx')
        },
        {
          find: /^@excalidraw\/excalidraw\/(.*)$/,
          replacement: (id: string) =>
            resolve(
              excalidrawRoot,
              'packages/excalidraw',
              id.replace(/^@excalidraw\/excalidraw\//, '')
            )
        },
        { find: /^@excalidraw\/common$/, replacement: resolve(excalidrawRoot, 'packages/common/src/index.ts') },
        { find: /^@excalidraw\/element$/, replacement: resolve(excalidrawRoot, 'packages/element/src/index.ts') },
        { find: /^@excalidraw\/math$/, replacement: resolve(excalidrawRoot, 'packages/math/src/index.ts') },
        { find: /^@excalidraw\/utils$/, replacement: resolve(excalidrawRoot, 'packages/utils/src/index.ts') },
        {
          find: /^@excalidraw\/common\/(.*)$/,
          replacement: (id: string) =>
            resolve(
              excalidrawRoot,
              'packages/common/src',
              id.replace(/^@excalidraw\/common\//, '')
            )
        },
        {
          find: /^@excalidraw\/element\/(.*)$/,
          replacement: (id: string) =>
            resolve(
              excalidrawRoot,
              'packages/element/src',
              id.replace(/^@excalidraw\/element\//, '')
            )
        },
        {
          find: /^@excalidraw\/math\/(.*)$/,
          replacement: (id: string) =>
            resolve(
              excalidrawRoot,
              'packages/math/src',
              id.replace(/^@excalidraw\/math\//, '')
            )
        },
        {
          find: /^@excalidraw\/utils\/(.*)$/,
          replacement: (id: string) =>
            resolve(
              excalidrawRoot,
              'packages/utils/src',
              id.replace(/^@excalidraw\/utils\//, '')
            )
        }
      ],
      dedupe: ['yjs']
    },
    server: {
      host: '127.0.0.1',
      ...(process.env.PDFVIEWER_VITE_PORT
        ? { port: Number(process.env.PDFVIEWER_VITE_PORT) }
        : {}),
      fs: {
        allow: [appRoot, excalidrawRoot],
        strict: false
      },
      headers: {
        'Access-Control-Allow-Origin': '*'
      }
    },
    plugins: [
      vanillaExtractPlugin({
        include: [
          /src\/.*\.css\.ts$/,
          /vendor\/blocksuite\/.*\.css\.ts$/,
          /node_modules\/@blocksuite\/.*\.css\.ts$/
        ]
      }),
      react()
    ]
  }
})
