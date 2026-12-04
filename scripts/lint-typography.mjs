#!/usr/bin/env node
// Enforces typographic punctuation in prose:
//   - curly apostrophes and quotation marks (’ ‘ “ ”), not straight ones (' ")
//   - unspaced em dashes (word—word), not hyphens, double hyphens or spaced dashes
//   - an ellipsis character (…), not three periods
//
// Usage:
//   node scripts/lint-typography.mjs [--fix] [files...]
//
// With no files, checks every .md and .njk file under src/. Code — fenced and
// inline code, Nunjucks tags, HTML tags, <script>/<style> blocks, URLs and YAML
// quote delimiters — is masked out so only prose is checked.

import { readFileSync, writeFileSync } from 'node:fs'
import { globSync } from 'glob'

// Attributes whose values are prose rather than code.
const PROSE_ATTRS = new Set(['alt', 'title', 'content', 'aria-label', 'placeholder'])

// Words that start with an elided letter: 'cause, 'til, 'em, 'round, 'n', 'tis, 'twas, '90s.
const ELISION = /^(?:(?:cause|cos|til|em|round|n|tis|twas)\b|\d0s\b)/i
// A quote after one of these closes; after anything else it opens.
const CLOSES_AFTER = /[\p{L}\p{N}.,!?;:)\]…’”%]/u
const ENDS_WORD = /^(?:$|[\s.,!?;:)\]…])/u

const blank = (s) => s.replace(/[^\n]/g, ' ')

function maskRegex(text, regex) {
    return text.replace(regex, blank)
}

function maskHtmlTag(tag) {
    // Keep only the values of prose attributes; blank everything else.
    let out = blank(tag)
    const attr = /([\w:-]+)\s*=\s*(["'])([\s\S]*?)\2/g
    let m
    while ((m = attr.exec(tag))) {
        if (!PROSE_ATTRS.has(m[1].toLowerCase())) continue
        const start = m.index + m[0].length - 1 - m[3].length
        out = out.slice(0, start) + m[3] + out.slice(start + m[3].length)
    }
    return out
}

function maskCode(text) {
    let t = text
    t = maskRegex(t, /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<![^>]*>/g)
    t = maskRegex(t, /<(script|style)\b[\s\S]*?<\/\1>/gi)
    t = maskRegex(t, /\{%[\s\S]*?%\}|\{\{[\s\S]*?\}\}|\{#[\s\S]*?#\}/g)
    t = maskRegex(t, /^(```|~~~)[\s\S]*?^\1/gm)
    t = maskRegex(t, /`[^`\n]*`/g)
    t = maskRegex(t, /\]\([^)\n]*\)/g)
    t = maskRegex(t, /https?:\/\/[^\s)>"]+/g)
    t = t.replace(/<\/?[a-zA-Z][^>]*>/g, maskHtmlTag)
    return t
}

// In front matter, blank keys and the delimiters of quoted YAML scalars (which
// may span lines), then mask code as in the body.
function maskFrontMatter(fm) {
    const chars = [...fm.replace(/^(\s*(?:-\s+)?)([\w-]+:)(?=\s|$)/gm, (m, a, b) => a + blank(b))]
    const opener = /(?:^|:|-)[ \t]+$/
    let line = ''
    for (let i = 0; i < chars.length; i++) {
        const q = chars[i]
        line = q === '\n' ? '' : line + q
        if ((q !== "'" && q !== '"') || !opener.test(line.slice(0, -1))) continue
        let j = i + 1
        while (j < chars.length) {
            if (q === "'" && chars[j] === "'" && chars[j + 1] === "'") j += 2
            else if (q === '"' && chars[j] === '\\') j += 2
            else if (chars[j] === q) break
            else j++
        }
        chars[i] = ' '
        if (j < chars.length) chars[j] = ' '
        line = ''
        i = j
    }
    return maskCode(chars.join(''))
}

// The character the straight quote at `i` (`length` characters long, 2 for an
// escaped YAML '') should become, or null to leave it alone.
function curlyFor(text, i, length) {
    const prev = text[i - 1] ?? '\n'
    const rest = text.slice(i + length)
    const closes = CLOSES_AFTER.test(prev) || (/[*_]/.test(prev) && ENDS_WORD.test(rest))
    if (text[i] === '"') return closes ? '”' : '“'
    if (closes) return '’'
    if (ELISION.test(rest)) return '’'
    return /^[\p{L}\p{N}“"]/u.test(rest) ? '‘' : null
}

function findReplacements(text, isMarkdown) {
    const fm = isMarkdown && text.match(/^---\n[\s\S]*?\n---\n/)
    const fmLength = fm ? fm[0].length : 0
    const masked = fm ? maskFrontMatter(fm[0]) + maskCode(text.slice(fmLength)) : maskCode(text)

    // Inside single-quoted YAML an apostrophe is escaped as '', so read a pair
    // in front matter as one quote character. Decide left to right, so each
    // quote sees the curly form of the one before it.
    const chars = masked.split('')
    const found = []
    for (const m of masked.matchAll(/''|['"]/g)) {
        const pairs =
            m[0].length === 2 && m.index < fmLength ? [2] : m[0].length === 2 ? [1, 1] : [1]
        let index = m.index
        for (const length of pairs) {
            const char = curlyFor(chars.join(''), index, length)
            if (char) {
                found.push({ index, length, char })
                for (let k = 0; k < length; k++) chars[index + k] = char
            }
            index += length
        }
    }
    return [...found, ...findDashesAndEllipses(masked)].sort((a, b) => a.index - b.index)
}

// Spaced hyphens, double hyphens and spaced en/em dashes between words become
// an unspaced em dash; three periods become an ellipsis. A dash that starts a
// line (a list item) is left alone.
function findDashesAndEllipses(masked) {
    const found = []
    // A blockquote attribution ("> - Name") uses a spaced em dash ("> — Name").
    for (const m of masked.matchAll(/(?<=^[ \t]*>[ \t]*)(?:\\?--?|–)(?= )/gm)) {
        found.push({ index: m.index, length: m[0].length, char: '—' })
    }
    const dash = /(?<=[^\s|>.!?])(?: +\\?(?:--?|–|—) +|--|(?<=\S)–(?=\S))(?=[^\s|])/g
    for (const m of masked.matchAll(dash)) {
        found.push({ index: m.index, length: m[0].length, char: '—' })
    }
    for (const m of masked.matchAll(/(?<!\.)\.\.\.(?!\.)/g)) {
        found.push({ index: m.index, length: 3, char: '…' })
    }
    return found
}

function position(text, index) {
    const before = text.slice(0, index)
    const line = before.split('\n').length
    const col = index - before.lastIndexOf('\n')
    return { line, col }
}

const args = process.argv.slice(2)
const fix = args.includes('--fix')
const fileArgs = args.filter((a) => a !== '--fix')
const files = fileArgs.length ? fileArgs : globSync('src/**/*.{md,njk}').sort()

let problems = 0
for (const file of files) {
    if (!/\.(md|njk)$/.test(file)) continue
    const text = readFileSync(file, 'utf8')
    const offsets = findReplacements(text, file.endsWith('.md'))
    if (!offsets.length) continue

    if (fix) {
        let out = text
        for (const { index, length, char } of [...offsets].reverse()) {
            out = out.slice(0, index) + char + out.slice(index + length)
        }
        writeFileSync(file, out)
        console.log(`${file}: fixed ${offsets.length} problem(s)`)
        continue
    }

    for (const { index, char } of offsets) {
        const { line, col } = position(text, index)
        const context = text.split('\n')[line - 1].trim()
        console.error(`${file}:${line}:${col} Use ${char}: ${context}`)
        problems++
    }
}

if (problems) {
    console.error(
        `\n${problems} typography problem(s) found. Run \`npm run lint:typography -- --fix\` to fix.`
    )
    process.exit(1)
}
