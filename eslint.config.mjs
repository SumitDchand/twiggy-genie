import { defineConfig, globalIgnores } from 'eslint/config'
import next from 'eslint-config-next/core-web-vitals'
import typescript from 'eslint-config-next/typescript'

export default defineConfig([
  ...next,
  ...typescript,
  globalIgnores(['.tools/**', '.next/**', 'next-env.d.ts', 'coverage/**', 'twiggy_genie_v1/**', 'public/voice/kokoro-js-*.web.js']),
])
