'use client'
// R55 (designs A–D): voice responses. Inline panels in the composer, never browser dialogs: Escape or the close
// button shuts them, and focus moves to the panel title on open.
//  C · VoiceOffer: the first-time "Get a more natural voice" card, then its download progress. Nothing is downloaded
//      before the person taps "Download natural voice".
//  D · VoiceSettings: the compact panel: on/off switch, natural or standard voice, and reading speed.
//  B · VoicePlaying: the strip shown while a reply is read: waveform, time and pause.
import {useEffect,useRef,useState,type KeyboardEvent} from 'react'
import {Icon} from '../../icons.tsx'
import {NATURAL_DOWNLOAD_MB,NATURAL_MODEL_BYTES,VOICE_SPEEDS,playClock,type NaturalSupport,type VoicePrefs} from './voice.ts'
import s from './genie.module.css'

const mb=(n:number)=>Math.round(n/1e6)
const escape=(close:()=>void)=>(e:KeyboardEvent)=>{if (e.key==='Escape') {e.stopPropagation();close()}}

export function VoiceOffer({mode,loaded,total,onDownload,onLater,onClose}:{mode:'asking'|'loading',loaded:number,total:number,
  onDownload():void,onLater():void,onClose():void}) {
  const title=useRef<HTMLHeadingElement>(null)
  useEffect(()=>{title.current?.focus()},[mode])
  // Measured against the model's known size: small config files finish first and would show 100% too early.
  const pct=Math.min(99,Math.round(loaded/Math.max(total,NATURAL_MODEL_BYTES)*100))
  return <section className={s.voiceOffer} role="dialog" aria-modal="false" aria-labelledby="voice-panel-title" aria-describedby="voice-panel-text"
    onKeyDown={escape(onClose)}>
    <span className={s.voiceArt} aria-hidden="true"><Icon name="audioLines" size={26}/></span>
    <div className={s.voiceBody}>
      <h3 id="voice-panel-title" ref={title} tabIndex={-1}>{mode==='asking'?'Get a more natural voice':'Downloading the natural voice'}</h3>
      <p id="voice-panel-text">{mode==='asking'
        ?'Download a high-quality voice model for more natural-sounding replies.'
        :'You can keep chatting while it downloads. Voice responses turn on when it’s ready.'}</p>
      {mode==='asking'?<p className={s.voiceMeta}>
        <span><Icon name="download" size={13}/><b className="num">{NATURAL_DOWNLOAD_MB} MB</b></span>
        <span>One-time download</span>
        <span><Icon name="shield" size={13}/>Runs on this device</span>
      </p>:<div className={s.voiceProgress}>
        <div className={s.bar} role="progressbar" aria-label="Voice download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><span style={{width:pct+'%'}}/></div>
        <small className="num" aria-live="polite">{loaded>0?`${pct}% · ${mb(loaded)} of about ${NATURAL_DOWNLOAD_MB} MB`:'Starting the download…'}</small>
      </div>}
      <div className={s.voiceActions}>
        {mode==='asking'?<>
          <button type="button" onClick={onDownload}><Icon name="download" size={16}/>Download natural voice</button>
          <button type="button" className={s.voiceSecondary} onClick={onLater}>Not now</button>
        </>:<button type="button" className={s.voiceSecondary} onClick={onClose}>Cancel download</button>}
      </div>
      <small className={s.voiceSource}>Kokoro-82M voice model (Apache-2.0), from Hugging Face and jsDelivr. Reply text stays on this device.</small>
    </div>
    {mode==='asking'&&<button type="button" className={s.voiceClose} aria-label="Close" onClick={onClose}><Icon name="x" size={16}/></button>}
  </section>
}

export function VoiceSettings({on,prefs,natural,cached,canDevice,onSwitch,onVoice,onSpeed,onClose}:{on:boolean,prefs:VoicePrefs,
  natural:NaturalSupport,cached:boolean,canDevice:boolean,onSwitch(on:boolean):void,onVoice(v:VoicePrefs['voice']):void,
  onSpeed(rate:number):void,onClose():void}) {
  const title=useRef<HTMLHeadingElement>(null)
  const [more,setMore]=useState(false)
  useEffect(()=>{title.current?.focus()},[])
  const naturalOk=natural==='yes'
  const chosen=naturalOk&&(prefs.voice==='natural'||!canDevice)?'natural':'device'
  const why=natural==='low-memory'?'Needs more memory than this device reports':natural==='no'?'Not available in this browser':''
  return <section className={s.voiceSettings} role="dialog" aria-modal="false" aria-labelledby="voice-settings-title" onKeyDown={escape(onClose)}>
    <div className={s.voiceRow}>
      <Icon name="volume" size={18}/>
      <h3 id="voice-settings-title" ref={title} tabIndex={-1}>Voice responses</h3>
      <button type="button" role="switch" aria-checked={on} aria-labelledby="voice-settings-title" className={s.switch}
        onClick={()=>onSwitch(!on)}><span/></button>
    </div>
    <div role="radiogroup" aria-label="Voice" className={s.voiceChoices}>
      <label className={s.voiceChoice} data-disabled={!naturalOk||undefined}>
        <input type="radio" name="genie-voice" checked={chosen==='natural'} disabled={!naturalOk} onChange={()=>onVoice('natural')}/>
        <span>Natural voice (Kokoro-82M)</span>
        {naturalOk?<em className={s.voiceBadgeText} data-ready={cached||undefined}>{cached?'Downloaded':NATURAL_DOWNLOAD_MB+' MB'}</em>:<small>{why}</small>}
      </label>
      <label className={s.voiceChoice} data-disabled={!canDevice||undefined}>
        <input type="radio" name="genie-voice" checked={chosen==='device'} disabled={!canDevice} onChange={()=>onVoice('device')}/>
        <span>Standard voice (Browser)</span>
      </label>
    </div>
    <button type="button" className={s.voiceMore} aria-expanded={more} aria-controls="voice-speed" onClick={()=>setMore(v=>!v)}>
      <Icon name="settings" size={16}/>Voice settings<Icon name="chevronDown" size={14}/></button>
    {more&&<div id="voice-speed" role="radiogroup" aria-label="Reading speed" className={s.voiceSpeed}>
      {VOICE_SPEEDS.map(v=><button type="button" role="radio" key={v.label} aria-checked={prefs.speed===v.rate} onClick={()=>onSpeed(v.rate)}>{v.label}</button>)}
    </div>}
  </section>
}

export function VoicePlaying({paused,elapsed,total,onPause}:{paused:boolean,elapsed:number,total:number|null,onPause():void}) {
  return <div className={s.playing} role="group" aria-label="Genie’s reply audio">
    <span className={s.wave} data-paused={paused||undefined} aria-hidden="true"><i/><i/><i/><i/><i/></span>
    <span className={s.playingText}>{paused?'Paused':'Playing Genie’s reply…'}</span>
    <span className="num" aria-hidden="true">{playClock(elapsed)}{total!==null?' / '+playClock(total):''}</span>
    <button type="button" className={s.playingButton} aria-label={paused?'Resume reading':'Pause reading'} onClick={onPause}>
      <Icon name={paused?'play':'pause'} size={14}/></button>
  </div>
}
