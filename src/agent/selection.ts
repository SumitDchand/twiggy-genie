import type {Choice,Proposal} from './contract.ts'

// Parse only complete references. A comparative embedded in a longer request is
// insufficient evidence for a mutation, even when the model supplies a dish ID.
const normalize=(text:string)=>text.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')
const ordinals=['first','second','third','fourth','fifth','sixth','seventh','eighth']
const comparison=/^(?:(which|what)(?: one| dish| option)? is |(?:add|choose|select|take) )?(?:the )?(cheapest|cheaper|lowest price|least expensive|fastest|quickest|mildest|least spicy|spiciest|most spicy)(?: one| dish| option)?$/
const simplify=(text:string)=>normalize(text).replace(/[.!?]+$/,'').replace(/^please /,'').replace(/,? please$/,'')
type Metric='price'|'spice'|'eta'
export type Comparison={metric:Metric,question:boolean,winner:Choice|undefined}

export function compareShown(text:string,choices:Choice[]):Comparison|undefined {
  const match=comparison.exec(simplify(text))
  if (!match) return
  const [,ask,kind]=match
  const metric=kind==='quickest'||kind==='fastest'?'eta':kind.includes('spic')||kind==='mildest'?'spice':'price'
  const question=!!ask||normalize(text).includes('?')
  const uncertain={metric,question,winner:undefined} as const
  if (!choices.length || (kind==='cheaper' && choices.length!==2) ||
      new Set(choices.map(c=>c.id)).size!==choices.length) return uncertain
  const scores:number[]=[]
  for (const c of choices) {
    const n=c[metric]
    if (n===null||!Number.isSafeInteger(n)||n<0||(metric==='spice'&&n>5)) return uncertain
    scores.push(n)
  }
  const highest=kind==='spiciest'||kind==='most spicy'
  const best=highest?Math.max(...scores):Math.min(...scores)
  const matches=choices.filter(c=>c[metric]===best)
  return {metric,question,winner:matches.length===1?matches[0]:undefined}
}

type Edit=Extract<Proposal,{tool:'add_to_cart'|'swap_milder'}>
export function portions(text:string) {
  if (normalize(text).includes('?')) return
  const s=simplify(text)
  const word=['','one','two','three','four','five','six','seven','eight','nine','ten'].indexOf(s)
  return word>0?word:/^(?:[1-9]|[1-4]\d|50)$/.test(s)?Number(s):undefined
}
export function discoveryQuantity(text:string) {
  const s=simplify(text)
  const value=/\bfor (one|two|three|four|five)$/.exec(s)?.[1]??/^order (\d{1,2}) [a-z]/.exec(s)?.[1]
  return value?portions(value):undefined
}
export function editQuantity(text:string,mode:'add'|'set',listed?:number) {
  const s=simplify(text)
  if (mode==='set') {
    if (s.startsWith('remove ')) return 0
    const step=/^set d\d{4} to (\d{1,2})$/.exec(s)
    if (step) return portions(step[1])
    return portions(/^make (?:it|that|this) (\w+)$/.exec(s)?.[1]??'')
  }
  if (/^(?:make|remove|swap) /.test(s)) return
  const number=/^add (\d+) d\d{4}$/.exec(s)?.[1]
  return number?portions(number):listed??1
}
export function literalSelection(text:string,items:{id:string,name:string}[],edit:Edit) {
  if (normalize(text).includes('?')) return
  const message=simplify(text)
  // R31: a cart stepper names the line and the new count; both must agree with the proposal.
  const step=/^set (d\d{4}) to (\d{1,2})$/.exec(message)
  if (step) return edit.tool==='add_to_cart' && edit.mode==='set' && edit.quantity===Number(step[2]) && edit.quantity>0 ?
    agree(items.find(i=>i.id===step[1].toUpperCase())?.id) : undefined
  if (edit.tool==='add_to_cart' && edit.mode==='set' && edit.quantity===0 && !message.startsWith('remove ')) return
  if (/^remove /.test(message) && !(edit.tool==='add_to_cart' && edit.mode==='set' && edit.quantity===0)) return
  if (/^(?:add|choose|select|take) /.test(message) && !(edit.tool==='add_to_cart' && edit.mode==='add')) return
  if (/^swap /.test(message) && edit.tool!=='swap_milder') return
  const value=message.replace(/^(?:add|choose|select|take|remove|swap) /,'').replace(/^the /,'')
  function agree(id?:string) {
    if (edit.dish_id!==undefined && edit.dish_id!==id) return
    if (items.filter(item=>item.id===id).length===1) return id
  }
  if (edit.tool==='swap_milder') {
    const source=/^swap (?:the )?([a-z]+(?: [a-z]+)*) for something (?:less spicy|milder)$/.exec(message)?.[1]
    if (source) {
      if (/\b(?:or|and|it|that|this|one|first|second|last)\b/.test(source)) return
      const matches=items.filter(item=>{
        const name=normalize(item.name).replace(/^the /,'')
        return name===source || (source==='paneer' && name.split(' ').includes(source))
      })
      return matches.length===1?agree(matches[0].id):undefined
    }
  }
  const explicit=/^(?:([1-9]|[1-4]\d|50) )?(d\d{4})$/.exec(value)
  if (explicit) {
    if (explicit[1] && !(edit.tool==='add_to_cart' && edit.quantity===Number(explicit[1]))) return
    return agree(items.find(i=>i.id===explicit[2].toUpperCase())?.id)
  }
  const position=value.replace(/ one$/,'')
  // A bare number might be a quantity. Require a named ordinal for a position.
  if (/^\d+$/.test(position)) return
  const index=position==='last'?items.length-1:ordinals.indexOf(position)
  if (index>=0) return agree(items[index]?.id)
  if (/\b(?:d\d{4}|or|and|cheapest|cheaper|lowest|fastest|quickest|mildest|spiciest|best)\b/.test(value)) return
  const named=items.filter(i=>normalize(i.name).replace(/^the /,'')===value)
  if (named.length===1) return agree(named[0].id)
  // R31: a removal may name part of one cart line ("remove the paneer one"). Whole words only, exactly one match.
  if (edit.tool==='add_to_cart' && edit.mode==='set' && edit.quantity===0 && /^[a-z]+(?: [a-z]+){0,4}$/.test(position) &&
      !/^(?:it|this|that|one)$/.test(position)) {
    const words=position.split(' ')
    const partial=items.filter(i=>{const name=normalize(i.name).split(/[^a-z0-9]+/);return words.every(w=>name.includes(w))})
    if (partial.length===1) return agree(partial[0].id)
  }
  if (items.length===1 && (/^(?:(?:add|remove|swap) (?:it|this|that|one)|(?:something )?(?:milder|less spicy)|(?:this|that)(?: one)?|it)$/.test(message) ||
      (edit.tool==='add_to_cart' && edit.mode==='set' && message.startsWith('make ') && editQuantity(message,'set'))))
    return agree(items[0].id)
}
