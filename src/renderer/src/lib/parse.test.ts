import { describe, expect, it } from 'vitest'
import { cn } from './cn'
import { tryParseJson } from './parse'

describe('tryParseJson', () => {
  it('parses the outermost object inside surrounding text', () => {
    expect(tryParseJson('answer: {"a":1,"b":{"c":2}} done')).toEqual({ a: 1, b: { c: 2 } })
  })

  it('returns null for invalid, missing or non-object JSON', () => {
    expect(tryParseJson('')).toBeNull()
    expect(tryParseJson('no braces')).toBeNull()
    expect(tryParseJson('} backwards {')).toBeNull()
    expect(tryParseJson('{broken: }')).toBeNull()
  })
})

describe('cn', () => {
  it('joins truthy class names only', () => {
    expect(cn('a', false, null, undefined, '', 'b')).toBe('a b')
    expect(cn()).toBe('')
  })
})
