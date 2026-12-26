import type {NextConfig} from 'next'

// R50 (D-23): cross-origin isolation, so Genie's optional natural voice (Kokoro, in a worker) can use WebAssembly
// threads: about 0.9x real time instead of 1.6x with one thread. Site-wide, because moving from / to /genie is a
// client-side navigation that keeps the first page's headers. The site loads nothing from other origins, and the
// voice's own downloads use CORS, so these headers block nothing it needs.
const isolated = [
  {key:'Cross-Origin-Opener-Policy', value:'same-origin'},
  {key:'Cross-Origin-Embedder-Policy', value:'require-corp'},
]

const config: NextConfig = {
  async headers() {
    return [
      {source:'/:path*', headers:isolated},
    ]
  },
}

export default config
