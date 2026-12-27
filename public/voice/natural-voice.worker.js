// R50: Genie's natural voice. Runs the Kokoro-82M text-to-speech model in this browser, in a worker, so the page never
// waits on it. kokoro-js 1.2.1 (Apache-2.0) is vendored next to this file from the npm tarball (integrity checked);
// see LICENSE-kokoro-js.txt. Loaded only after the user agrees to the download in the read-aloud panel.
// The model (Apache-2.0) comes from Hugging Face and the ONNX runtime from jsDelivr; the browser caches both.
// Messages in:  {type:'load'} | {type:'speak', id, text, speed?}
// Messages out: {type:'progress', loaded, total} | {type:'ready', ms} | {type:'audio', id, samples, rate, ms}
//               | {type:'error', id?, message}
import {KokoroTTS} from './kokoro-js-1.2.1.web.js'

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX'
const VOICE = 'af_heart'
const files = new Map()
let loading = null
let chain = Promise.resolve()

function progress(p) {
  if (p.status !== 'progress' || !p.file || !p.total) return
  files.set(p.file, {loaded:p.loaded, total:p.total})
  let loaded = 0, total = 0
  for (const f of files.values()) { loaded += f.loaded; total += f.total }
  self.postMessage({type:'progress', loaded, total})
}

self.onmessage = async ({data}) => {
  if (data?.type === 'load') {
    const t0 = performance.now()
    try {
      loading ??= KokoroTTS.from_pretrained(MODEL, {dtype:'q8', device:'wasm', progress_callback:progress})
      const tts = await loading
      // Warm up once (loads the voice file and prepares the engine), so the first real reply starts sooner.
      await tts.generate('Ready.', {voice:VOICE, speed:1})
      self.postMessage({type:'ready', ms:Math.round(performance.now() - t0)})
    } catch (e) {
      loading = null
      self.postMessage({type:'error', message:String(e?.message ?? e).slice(0, 200)})
    }
  } else if (data?.type === 'speak') {
    // One model run at a time: pieces are queued in the order they arrive.
    chain = chain.then(() => speak(data))
  }
}

async function speak(data) {
  try {
    const tts = await loading
    const t0 = performance.now()
    // R55: the reading speed chosen in voice settings, kept to a sensible range.
    const speed = Math.min(1.5, Math.max(0.7, Number(data.speed) || 1))
    const out = await tts.generate(String(data.text).slice(0, 600), {voice:VOICE, speed})
    const samples = out.audio
    self.postMessage({type:'audio', id:data.id, samples, rate:out.sampling_rate, ms:Math.round(performance.now() - t0)}, [samples.buffer])
  } catch (e) {
    self.postMessage({type:'error', id:data.id, message:String(e?.message ?? e).slice(0, 200)})
  }
}
