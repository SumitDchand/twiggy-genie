import { pathToFileURL } from 'node:url'
import { createServer } from 'node:http'
import { makePreview } from './handler.ts'

const host = '127.0.0.1'
export function previewServer() {
  let handler: ReturnType<typeof makePreview> | undefined
  const server = createServer(async (req,res)=>{
    const addr = server.address()
    if (!addr || typeof addr === 'string') { res.writeHead(503).end(); return }
    const port = addr.port
    const origin = 'http://' + host + ':' + port
    const handle = handler ??= makePreview(origin)
    if (req.headers.host !== host + ':' + port || !req.url?.startsWith('/') || req.url.startsWith('//')) {
      res.writeHead(403).end()
      return
    }
    try {
      const bytes = new Uint8Array(16384)
      let length = 0
      for await (const chunk of req) {
        length += chunk.length
        if (length > 16384) {
          res.writeHead(413).end()
          return
        }
        bytes.set(chunk, length - chunk.length)
      }
      const headers = new Headers()
      for (const key of ['authorization','content-type','origin']) {
        const value = req.headers[key]
        if (typeof value==='string') headers.set(key,value)
      }
      const result = await handle(new Request(origin+req.url,{
        method:req.method, headers, body:req.method==='POST' ? bytes.subarray(0,length) : undefined,
      }))
      res.writeHead(result.status,Object.fromEntries(result.headers))
      res.end(Buffer.from(await result.arrayBuffer()))
    } catch {
      res.writeHead(500).end()
    }
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = previewServer()
  server.on('error', () => {
    console.error('Cannot bind the loopback preview. Check local permissions and port 4173.')
    process.exitCode = 1
  })
  server.listen(4173,host,()=>console.log('Twiggy Genie · offline test fixtures only · http://127.0.0.1:4173 · Ctrl+C to stop'))
}
