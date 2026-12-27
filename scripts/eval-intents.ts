// M6 intent evaluation CLI (Claude-owned). Default: print the plan and exit. Nothing is executed.
//   node scripts/eval-intents.ts [--ids 1,2,3 | --limit N] [--default-budget 500] [--json]
//   node scripts/eval-intents.ts --execute --transport synthetic-fixture [--confirm-after-preview]
//       [--turn-timeout-ms 45000] [--deadline-ms 1200000]
//       [--price-in-per-mtok X --price-out-per-mtok Y --currency USD]
// Execution accepts only the reviewed synthetic fixture, identified by name and pinned by SHA-256.
// The hash is checked before the file is imported. No other module path is ever loaded, and no
// live transport exists here: a real route or provider needs a reviewed code change and owner
// approval. This file holds no credentials and creates none. Output goes to stdout only.
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {loadIntents} from '../src/eval/intents.ts'
import {loadCatalog} from '../src/eval/score.ts'
import {loadMenu} from '../src/eval/noMatch.ts'
import {execute, plan, summarize, type Pricing, type Transport} from '../src/eval/runner.ts'

/** The only executable target. Update the pin only after reviewing the fixture's new bytes. */
export const SYNTHETIC_FIXTURE = Object.freeze({
  name:'synthetic-fixture',
  sha256:'2ebc5765b568eb79c29db07d1ad907179280f3c3aaac5ccbb9eda7892cfaa25b',
})

type IO = {out:(s:string)=>void, err:(s:string)=>void}
const int = (v:string|undefined) => v === undefined ? undefined : /^\d+$/.test(v) ? Number(v) : NaN

export async function main(argv:string[], io:IO = {out:s => process.stdout.write(s), err:s => process.stderr.write(s)}):Promise<number> {
  let a
  try {
    a = parseArgs({args:argv, strict:true, options:{
      ids:{type:'string'}, limit:{type:'string'}, 'default-budget':{type:'string'}, json:{type:'boolean'},
      execute:{type:'boolean'}, transport:{type:'string',multiple:true}, 'confirm-after-preview':{type:'boolean'},
      'turn-timeout-ms':{type:'string'}, 'deadline-ms':{type:'string'},
      'price-in-per-mtok':{type:'string'}, 'price-out-per-mtok':{type:'string'}, currency:{type:'string'},
    }}).values
  } catch (e) { io.err('Usage error: ' + (e as Error).message + '\n'); return 2 }
  try {
    const ids = a.ids?.split(',').map(s => int(s.trim()) as number)
    if (ids?.some(n => !Number.isSafeInteger(n))) throw new Error('--ids must be comma-separated integers')
    const p = plan(loadIntents(), {ids, limit:int(a.limit), defaultBudget:int(a['default-budget']),
      confirmAfterPreview:a['confirm-after-preview'] === true})
    if (!a.execute) {
      io.out(a.json ? JSON.stringify(p, null, 2) + '\n' : summarize(p))
      return 0
    }
    if (a.transport?.length !== 1 || a.transport[0] !== SYNTHETIC_FIXTURE.name) {
      io.err(`--execute accepts only --transport ${SYNTHETIC_FIXTURE.name}. No module path is loaded and no live transport is approved.\n`)
      return 2
    }
    const bytes=fs.readFileSync(new URL('../tests/eval/fakeTransport.ts',import.meta.url))
    const digest = createHash('sha256').update(bytes).digest('hex')
    if (digest !== SYNTHETIC_FIXTURE.sha256) {
      io.err('Synthetic fixture bytes differ from the reviewed pin. Review it and update the pin before running.\n')
      return 2
    }
    const priceIn = a['price-in-per-mtok'], priceOut = a['price-out-per-mtok']
    let pricing:Pricing | undefined
    if (priceIn !== undefined || priceOut !== undefined) {
      const pin = Number(priceIn), pout = Number(priceOut)
      if (!priceIn?.trim() || !priceOut?.trim() || !Number.isFinite(pin) || !Number.isFinite(pout) ||
          pin<0 || pout<0 || !a.currency?.trim()) throw new Error('pricing needs both finite prices and --currency')
      pricing = {inputPerMTok:pin, outputPerMTok:pout, currency:a.currency}
    }
    // Load exactly the verified bytes. The pinned fixture has type-only imports.
    // No second path lookup between verification and evaluation.
    const js=stripTypeScriptTypes(bytes.toString('utf8'))
    const mod=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64')) as {createTransport?:()=>Transport}
    const transport=mod.createTransport?.()
    if (!transport || transport.synthetic !== true) { io.err('Fixture did not return a synthetic transport.\n'); return 2 }
    const r = await execute(p, transport, loadCatalog(),
      {turnTimeoutMs:int(a['turn-timeout-ms']), deadlineMs:int(a['deadline-ms']), pricing, menu:loadMenu()})
    io.out(a.json ? JSON.stringify(r, null, 2) + '\n' : summarize(r))
    return 0
  } catch (e) {
    io.err('Error: ' + (e instanceof Error ? e.message : 'unknown') + '\n')
    return 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2))
}
