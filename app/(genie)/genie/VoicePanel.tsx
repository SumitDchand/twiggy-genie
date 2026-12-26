'use client'
// R50: the read-aloud panel. It asks once before Genie downloads its natural voice, then shows the download.
// Inline in the composer (not a browser dialog): Escape or Cancel closes it, and focus moves to its title on open.
import {useEffect,useRef} from 'react'
import {Icon} from '../../icons.tsx'
import {NATURAL_DOWNLOAD_MB,NATURAL_MODEL_BYTES} from './voice.ts'
import s from './genie.module.css'

const mb=(n:number)=>Math.round(n/1e6)

export function VoicePanel({mode,loaded,total,onProceed,onDevice,onCancel}:{mode:'asking'|'loading',loaded:number,total:number,
  onProceed():void,onDevice():void,onCancel():void}) {
  const title=useRef<HTMLHeadingElement>(null)
  useEffect(()=>{title.current?.focus()},[mode])
  // Measured against the model's known size: small config files finish first and would show 100% too early.
  const pct=Math.min(99,Math.round(loaded/Math.max(total,NATURAL_MODEL_BYTES)*100))
  return <section className={s.voicePanel} role="dialog" aria-modal="false" aria-labelledby="voice-panel-title" aria-describedby="voice-panel-text"
    onKeyDown={e=>{if (e.key==='Escape') {e.stopPropagation();onCancel()}}}>
    <div className={s.voiceHead}>
      <span className={s.voiceBadge} aria-hidden="true"><Icon name="volume" size={18}/></span>
      <div>
        <h3 id="voice-panel-title" ref={title} tabIndex={-1}>{mode==='asking'?'Turn on Genie’s natural voice?':'Downloading Genie’s natural voice'}</h3>
        <p id="voice-panel-text">{mode==='asking'
          ?<>Replies are read in a natural-sounding voice made on this device. It needs a one-time download of about <b className="num">{NATURAL_DOWNLOAD_MB} MB</b>; this browser keeps it for next time.</>
          :<>You can keep chatting while it downloads. Read-aloud turns on when it is ready.</>}</p>
      </div>
    </div>
    {mode==='asking'?<ul className={s.voiceFacts}>
      <li><Icon name="cloud" size={14}/>About {NATURAL_DOWNLOAD_MB} MB, once. Wi-Fi is best</li>
      <li><Icon name="shield" size={14}/>Reply text stays on this device</li>
      <li><Icon name="clock" size={14}/>Best on a laptop or a recent phone</li>
    </ul>:<div className={s.voiceProgress}>
      <div className={s.bar} role="progressbar" aria-label="Voice download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><span style={{width:pct+'%'}}/></div>
      <small className="num" aria-live="polite">{loaded>0?`${pct}% · ${mb(loaded)} of about ${NATURAL_DOWNLOAD_MB} MB`:'Starting the download…'}</small>
    </div>}
    <div className={s.voiceActions}>
      {mode==='asking'?<>
        <button type="button" className={s.link} onClick={onDevice}>Use my device’s voice instead</button>
        <span>
          <button type="button" className={s.voiceSecondary} onClick={onCancel}>Cancel</button>
          <button type="button" onClick={onProceed}><Icon name="check" size={16}/>Download and turn on</button>
        </span>
      </>:<span><button type="button" className={s.voiceSecondary} onClick={onCancel}>Cancel download</button></span>}
    </div>
    <small className={s.voiceSource}>Kokoro-82M voice model (Apache-2.0), downloaded from Hugging Face and jsDelivr.</small>
  </section>
}
