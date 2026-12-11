/**
 * Every Local API call the plugin makes states its access mode. Payload 3
 * skips access control when the option is missing; Payload 4 does not, so an
 * implicit call would start failing there.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const OPERATIONS = new Set([
  'count',
  'create',
  'delete',
  'find',
  'findByID',
  'findGlobal',
  'update',
  'updateGlobal',
])

const sources = path.join(import.meta.dirname, '..')

const files = fs
  .readdirSync(sources, { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.tsx?$/.test(file) && !file.startsWith('__tests__'))

const localApiCalls = files.flatMap((file) => {
  const text = fs.readFileSync(path.join(sources, file), 'utf8')
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const calls: Array<{ where: string; explicit: boolean }> = []
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      OPERATIONS.has(node.expression.name.text) &&
      /(^|\.)payload$/.test(node.expression.expression.getText())
    ) {
      const options = node.arguments[0]
      calls.push({
        where: `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`,
        explicit:
          !!options &&
          ts.isObjectLiteralExpression(options) &&
          options.properties.some((property) => property.name?.getText() === 'overrideAccess'),
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return calls
})

describe('Local API calls', () => {
  it('are found in the sources', () => {
    expect(localApiCalls.length).toBeGreaterThan(15)
  })

  it('all set overrideAccess', () => {
    expect(localApiCalls.filter((call) => !call.explicit).map((call) => call.where)).toEqual([])
  })
})
