const LABEL = 12

// One space between words, none around them: names are typed in by hand.
export const tidy = (text) => text.trim().replace(/\s+/g, ' ')

// What fits on a parcel label.
export const short = (text) => tidy(text).slice(0, LABEL).trim()

export const keyOf = (text) => short(text).toLowerCase()

export const right = (text, width) => String(text).padStart(width)

export const left = (text, width) => String(text).padEnd(width)
