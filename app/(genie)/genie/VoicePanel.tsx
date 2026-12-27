'use client'
// R55 (designs A–D): voice responses. Inline panels in the composer, never browser dialogs: Escape or the close
// button shuts them, and focus moves to the panel title on open.
//  C · VoiceOffer: the first-time "Get a more natural voice" card, then its download progress. Nothing is downloaded
//      before the person taps "Download natural voice".
//  D · VoiceSettings: the compact panel: on/off switch, natural or standard voice, and reading speed.
//  B · VoicePlaying: the strip shown while a reply is read: waveform, time and pause.
import {useEffect,useId,useRef,useState,type KeyboardEvent} from 'react'
import {Icon} from '../../icons.tsx'
import {NATURAL_DOWNLOAD_MB,NATURAL_MODEL_BYTES,VOICE_SPEEDS,playClock,type NaturalSupport,type VoicePrefs} from './voice.ts'
import s from './genie.module.css'

const mb=(n:number)=>Math.round(n/1e6)
/** R61: the panel's decorative wave: flat, one soft rise right of centre, flat again. */
const WAVE='M0 34 C 34 34, 52 33, 66 27 S 82 7, 94 7 S 110 25, 124 30 S 146 34, 160 34'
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
        <span><Icon name="shield" size={13}/>Stored on this device</span>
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
  const wave='vpw'+useId().replace(/[^a-zA-Z0-9_-]/g,'')
  useEffect(()=>{title.current?.focus()},[])
  const naturalOk=natural==='yes'
  const chosen=naturalOk&&(prefs.voice==='natural'||!canDevice)?'natural':'device'
  const why=natural==='low-memory'?'Needs more memory than this device reports':natural==='no'?'Not available in this browser':''
  // R59: the owner's redesign. One integrated panel above the composer: title row with the on/off switch, two
  // side-by-side voice cards (the chosen one has the green border and a filled radio), the natural voice's facts,
  // then the expandable "Voice settings" row. Choosing the natural voice before it is downloaded still opens the
  // download offer (nothing is fetched without "Download natural voice"); the standard voice needs no download.
  return <section className={s.voicePanel} role="dialog" aria-modal="false" aria-labelledby="voice-settings-title" aria-describedby="voice-settings-sub"
    onKeyDown={escape(onClose)}>
    <div className={s.vpHead}>
      <span className={s.vpArt} aria-hidden="true"><Icon name="audioLines" size={24}/></span>
      <div className={s.vpTitles}>
        <h3 id="voice-settings-title" ref={title} tabIndex={-1}>Voice responses</h3>
        <p id="voice-settings-sub">Choose how Genie’s replies sound</p>
      </div>
      {/* R61: a static, decorative wave: a soft green glow under one curve, fading out at both ends. It never reacts to
          speech; it is brighter while voice responses are on. Plain SVG gradients, no script and no audio analysis. */}
      <svg className={s.vpAccent} data-on={on||undefined} viewBox="0 0 160 40" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id={wave+'f'} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="currentColor" stopOpacity=".45"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/></linearGradient>
          {/* The mask is luminance: white where the wave shows, fading to nothing at both ends. */}
          <linearGradient id={wave+'e'} x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#fff" stopOpacity="0"/><stop offset=".58" stopColor="#fff"/><stop offset="1" stopColor="#fff" stopOpacity="0"/></linearGradient>
          <mask id={wave+'m'} maskUnits="userSpaceOnUse" x="0" y="0" width="160" height="40"><rect width="160" height="40" fill={'url(#'+wave+'e)'}/></mask>
          <filter id={wave+'b'} x="-10%" y="-60%" width="120%" height="220%"><feGaussianBlur stdDeviation="2.6"/></filter>
        </defs>
        <g mask={'url(#'+wave+'m)'}>
          <path d={WAVE+' L 160 40 L 0 40 Z'} fill={'url(#'+wave+'f)'}/>
          <path className={s.vpGlow} d={WAVE} fill="none" stroke="currentColor" strokeWidth="6" strokeLinecap="round" filter={'url(#'+wave+'b)'}/>
          <path d={WAVE} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
        </g>
      </svg>
      <button type="button" role="switch" aria-checked={on} aria-labelledby="voice-settings-title" className={s.switch}
        onClick={()=>onSwitch(!on)}><span/></button>
    </div>
    {/* R61: close (APG button pattern): a native button with a name; Enter and Space activate it, Escape still works,
        and focus goes back to the composer's speaker button, which stays the other way to open and close the panel. */}
    <button type="button" className={s.voiceClose} aria-label="Close voice settings" title="Close" onClick={onClose}><Icon name="x" size={16}/></button>
    <div role="radiogroup" aria-label="Voice" className={s.vpOptions}>
      <label className={s.vpOption} data-selected={chosen==='natural'||undefined} data-disabled={!naturalOk||undefined}>
        <input type="radio" name="genie-voice" checked={chosen==='natural'} disabled={!naturalOk} onChange={()=>onVoice('natural')}/>
        <Icon name="audioLines" size={22} className={s.vpOptionIcon}/>
        <span className={s.vpOptionText}><strong>Natural voice (Kokoro-82M)</strong><small>{naturalOk?'More natural and expressive':why}</small></span>
        {naturalOk&&<em className={s.voiceBadgeText} data-ready={cached||undefined}>{cached?'Downloaded':NATURAL_DOWNLOAD_MB+' MB'}</em>}
      </label>
      <label className={s.vpOption} data-selected={chosen==='device'||undefined} data-disabled={!canDevice||undefined}>
        <input type="radio" name="genie-voice" checked={chosen==='device'} disabled={!canDevice} onChange={()=>onVoice('device')}/>
        <Icon name="volume" size={22} className={s.vpOptionIcon}/>
        <span className={s.vpOptionText}><strong>Standard voice (Browser)</strong><small>{canDevice?'Lightweight, system voice':'Not available in this browser'}</small></span>
      </label>
    </div>
    {naturalOk&&<ul className={s.vpCues} aria-label="About the natural voice">
      <li><Icon name="download" size={16}/>{cached?'Downloaded once':'One-time download'}</li>
      <li><Icon name="laptop" size={16}/>Works offline</li>
      <li><Icon name="shield" size={16}/>Stored on this device</li>
    </ul>}
    <button type="button" className={s.voiceMore} aria-expanded={more} aria-controls="voice-speed" onClick={()=>setMore(v=>!v)}>
      <Icon name="settings" size={17}/>Voice settings<Icon name="chevronDown" size={16}/></button>
    {more&&<div id="voice-speed" className={s.vpMore}>
      <div role="radiogroup" aria-label="Reading speed" className={s.voiceSpeed}>
        {VOICE_SPEEDS.map(v=><button type="button" role="radio" key={v.label} aria-checked={prefs.speed===v.rate} onClick={()=>onSpeed(v.rate)}>{v.label}</button>)}
      </div>
      {naturalOk&&<small className={s.voiceSource}>After its one-time download, the natural voice makes speech on this device without a connection (Genie’s chat itself still needs one). Kokoro-82M model (Apache-2.0) from Hugging Face; runtime from jsDelivr.</small>}
    </div>}
  </section>
}

export function VoicePlaying({paused,elapsed,total,onPause,onClose}:{paused:boolean,elapsed:number,total:number|null,onPause():void,onClose():void}) {
  return <div className={s.playing} role="group" aria-label="Genie’s reply audio">
    <span className={s.wave} data-paused={paused||undefined} aria-hidden="true"><i/><i/><i/><i/><i/></span>
    <span className={s.playingText}>{paused?'Paused':'Playing Genie’s reply…'}</span>
    <span className="num" aria-hidden="true">{playClock(elapsed)}{total!==null?' / '+playClock(total):''}</span>
    <button type="button" className={s.playingButton} aria-label={paused?'Resume reading':'Pause reading'} onClick={onPause}>
      <Icon name={paused?'play':'pause'} size={14}/></button>
    {/* R59: closes the player and stops this reply. Voice responses stay as they are (on), and the chat is untouched. */}
    <button type="button" className={s.playingClose} aria-label="Stop and close the reply player" title="Stop and close" onClick={onClose}>
      <Icon name="x" size={14}/></button>
  </div>
}
