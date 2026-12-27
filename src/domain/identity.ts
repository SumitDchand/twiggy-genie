/**
 * R58: a person's small profile icon: one letter and a colour tone. The tone comes from the account's user id
 * (FNV-1a), so the same person gets the same colour in the header, in every group and on every dish they add, and a
 * new account gets one automatically. Within a group the tones are made distinct for people who share a letter
 * (`distinctIcons`), so two people called Sam never look alike. Only the letter and tone reach a page: never the user
 * id, login, delivery, diet or budget details.
 */
export const ICON_TONES = 10

export function iconTone(userId:string):number {
  let h = 0x811c9dc5
  for (const c of userId) { h ^= c.codePointAt(0)!; h = Math.imul(h, 0x01000193) >>> 0 }
  return h % ICON_TONES
}

/** The first character of a name, upper-cased ("sumit" → "S"); "?" for an empty name. */
export function initialOf(name:string):string {
  const first = [...name.trim()][0]
  return first ? first.toLocaleUpperCase() : '?'
}

/**
 * Icons for people in order (host first). Each keeps their own tone unless someone earlier with the same letter has
 * it already; then the next free tone for that letter is used. With ten tones and at most nine people, every pair of
 * people in a group differs in letter or tone.
 */
export function distinctIcons(people:readonly {userId:string, name:string}[]):{letter:string, tone:number}[] {
  const taken = new Map<string, Set<number>>()
  return people.map(p => {
    const letter = initialOf(p.name)
    const used = taken.get(letter) ?? new Set<number>()
    taken.set(letter, used)
    let tone = iconTone(p.userId)
    for (let i = 0; i < ICON_TONES && used.has(tone); i++) tone = (tone + 1) % ICON_TONES
    used.add(tone)
    return {letter, tone}
  })
}
